import { describe, expect, it } from "vitest";
import {
  apiPriority,
  clockLabel,
  dueParts,
  dueText,
  groupTasks,
  priorityLabel,
  rowMeta,
  uiPriority,
  type ListTask,
  dueTone,
} from "./todoistTasks";

const NOW = new Date(2026, 11, 15, 10, 0); // Tue 15 Dec 2026, 10:00 local

function task(id: string, date: string | null, priority = 1, content = id): ListTask {
  return { id, content, projectId: "p1", priority, due: date ? { date, string: null, recurring: false } : null, parentId: null };
}

describe("priorities", () => {
  it("swaps Todoist's numbers", () => {
    expect(uiPriority(4)).toBe(1);
    expect(uiPriority(1)).toBe(4);
    expect(apiPriority(1)).toBe(4);
    expect(apiPriority(4)).toBe(1);
    expect(apiPriority(apiPriority(2))).toBe(2);
  });
  it("shows P1 to P3 and nothing for P4", () => {
    expect(priorityLabel(4)).toBe("P1");
    expect(priorityLabel(3)).toBe("P2");
    expect(priorityLabel(2)).toBe("P3");
    expect(priorityLabel(1)).toBeNull();
  });
});

describe("dueParts", () => {
  it("reads a date, a local time and an instant", () => {
    expect(dueParts("2026-12-16")).toEqual({ day: "2026-12-16", time: null });
    expect(dueParts("2026-12-16T15:00:00")).toEqual({ day: "2026-12-16", time: "15:00" });
    const inst = new Date(2026, 11, 16, 9, 30);
    expect(dueParts(inst.toISOString())).toEqual({ day: "2026-12-16", time: "09:30" });
    expect(dueParts("garbage")).toBeNull();
  });
  it("labels the clock", () => {
    expect(clockLabel("15:00")).toBe("3 PM");
    expect(clockLabel("09:30")).toBe("9:30 AM");
    expect(clockLabel("00:05")).toBe("12:05 AM");
    expect(clockLabel("12:00")).toBe("12 PM");
  });
});

describe("groupTasks", () => {
  const tasks = [
    task("late2", "2026-12-14T09:00:00"),
    task("late1", "2026-12-10"),
    task("t-untimed", "2026-12-15", 4),
    task("t-timed", "2026-12-15T14:00:00", 1),
    task("wed", "2026-12-16"),
    task("next-tue", "2026-12-22"),
    task("too-far", "2026-12-23"),
    task("undated", null),
  ];
  const groups = groupTasks(tasks, NOW);
  it("makes Overdue, Today, then each day with tasks", () => {
    expect(groups.map((g) => g.key)).toEqual(["overdue", "today", "2026-12-16", "2026-12-22"]);
    expect(groups.map((g) => g.label)).toEqual(["Overdue", "Today", "Wed 16 Dec", "Tue 22 Dec"]);
  });
  it("orders overdue by date and today by time, then priority", () => {
    expect(groups[0].tasks.map((t) => t.id)).toEqual(["late1", "late2"]);
    expect(groups[1].tasks.map((t) => t.id)).toEqual(["t-timed", "t-untimed"]);
  });
  it("drops undated tasks and tasks past the window", () => {
    const ids = groups.flatMap((g) => g.tasks.map((t) => t.id));
    expect(ids).not.toContain("undated");
    expect(ids).not.toContain("too-far");
  });
  it("is empty with no tasks", () => {
    expect(groupTasks([], NOW)).toEqual([]);
  });
});

describe("row text", () => {
  it("names the day only for overdue rows", () => {
    const t = task("a", "2026-12-14T09:00:00", 4);
    expect(dueText(t, "overdue")).toBe("Mon 14 Dec 9 AM");
    expect(dueText(t, "today")).toBe("9 AM");
    expect(dueText(task("b", "2026-12-16"), "2026-12-16")).toBe("");
  });
  it("joins project, priority and due", () => {
    const t = task("a", "2026-12-15T15:00:00", 4);
    expect(rowMeta(t, "today", [{ id: "p1", name: "Luxvps" }])).toEqual(["Luxvps", "P1", "3 PM"]);
    expect(rowMeta(task("b", "2026-12-15", 1), "today", [])).toEqual([]);
  });
});

import { effectiveLeftTab, leftTabs } from "./todaySettings";

describe("left column tabs", () => {
  it("lists the tabs that are on", () => {
    expect(leftTabs(false, false)).toEqual(["today"]);
    expect(leftTabs(true, false)).toEqual(["today", "tasks"]);
    expect(leftTabs(false, true)).toEqual(["today", "habits"]);
    expect(leftTabs(true, true)).toEqual(["today", "habits", "tasks"]);
  });
  it("falls back to Today when the stored tab is off", () => {
    expect(effectiveLeftTab("tasks", leftTabs(false, true))).toBe("today");
    expect(effectiveLeftTab("habits", leftTabs(true, false))).toBe("today");
    expect(effectiveLeftTab("tasks", leftTabs(true, true))).toBe("tasks");
  });
});

import { dueFieldText, dueToSend } from "./todoistTasks";
describe("dueToSend", () => {
  it("drops the weekday in front of a full date and nothing else", () => {
    expect(dueToSend("Tue 15 Dec 9:30am")).toBe("15 Dec 9:30am");
    expect(dueToSend(" Tuesday 18 Dec ")).toBe("18 Dec");
    expect(dueToSend("fri 3pm")).toBe("fri 3pm");
    expect(dueToSend("monday")).toBe("monday");
    expect(dueToSend("every fri")).toBe("every fri");
    expect(dueToSend("")).toBe("");
  });
});

describe("dueFieldText", () => {
  it("writes plain words Todoist reads back", () => {
    expect(dueFieldText(task("a", "2026-12-15T09:30:00"))).toBe("Tue 15 Dec 9:30am");
    expect(dueFieldText(task("a", "2026-12-16"))).toBe("Wed 16 Dec");
    expect(dueFieldText(task("a", null))).toBe("");
    const rec = { ...task("a", "2026-12-16"), due: { date: "2026-12-16", string: "every day", recurring: true } };
    expect(dueFieldText(rec)).toBe("every day");
  });
});

describe("dueTone", () => {
  const due = (date: string | null): ListTask => ({
    id: "x", content: "x", projectId: "p", priority: 1, parentId: null,
    due: date ? { date, string: null, recurring: false } : null,
  });
  it("tells late, today, tomorrow and later apart by the day, not the time", () => {
    expect(dueTone(due("2026-12-20"), "2026-12-21")).toBe("overdue");
    expect(dueTone(due("2026-12-21T08:00:00"), "2026-12-21")).toBe("today");
    expect(dueTone(due("2026-12-22"), "2026-12-21")).toBe("tomorrow");
    expect(dueTone(due("2026-12-23"), "2026-12-21")).toBe("later");
  });
  it("crosses the end of a month and a year", () => {
    expect(dueTone(due("2027-01-01"), "2026-12-31")).toBe("tomorrow");
  });
  it("has no tone without a date", () => {
    expect(dueTone(due(null), "2026-12-21")).toBeNull();
  });
});
