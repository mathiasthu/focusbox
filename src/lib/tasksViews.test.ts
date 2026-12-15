import { describe, expect, it } from "vitest";
import {
  dueText,
  groupNoDate,
  groupProject,
  parseView,
  projectCounts,
  quickFallback,
  quickPatch,
  rowMeta,
  viewKey,
  type ListTask,
  type TasksView,
} from "./todoistTasks";

const NOW = new Date(2026, 11, 15, 10, 0); // Tue 15 Dec 2026, 10:00 local
const PROJECTS = [
  { id: "inbox", name: "Inbox" },
  { id: "lux", name: "Luxvps" },
  { id: "home", name: "Home" },
];

function task(id: string, projectId: string, date: string | null, priority = 1): ListTask {
  return { id, content: id, projectId, priority, due: date ? { date, string: null, recurring: false } : null, parentId: null };
}

describe("view keys", () => {
  it("round-trip through localStorage strings", () => {
    const views: TasksView[] = [
      { kind: "upcoming" },
      { kind: "nodate" },
      { kind: "project", projectId: null },
      { kind: "project", projectId: "6Jf8VQXxpwv56VQ7" },
    ];
    for (const v of views) expect(parseView(viewKey(v))).toEqual(v);
  });

  it("falls back to Upcoming for anything unknown", () => {
    expect(parseView(null)).toEqual({ kind: "upcoming" });
    expect(parseView("weird")).toEqual({ kind: "upcoming" });
    expect(parseView("project:")).toEqual({ kind: "upcoming" });
  });
});

describe("groupNoDate", () => {
  it("lists undated tasks by project, in project order, highest priority first", () => {
    const g = groupNoDate(
      [
        task("home-a", "home", null),
        task("lux-low", "lux", null, 1),
        task("dated", "lux", "2026-12-16"),
        task("lux-p1", "lux", null, 4),
        task("lost", "gone", null),
      ],
      PROJECTS,
    );
    expect(g.map((x) => x.label)).toEqual(["Luxvps", "Home", "Other"]);
    expect(g[0].tasks.map((t) => t.id)).toEqual(["lux-p1", "lux-low"]);
    expect(g.flatMap((x) => x.tasks).some((t) => t.id === "dated")).toBe(false);
  });

  it("is empty when every task has a date", () => {
    expect(groupNoDate([task("a", "lux", "2026-12-15")], PROJECTS)).toEqual([]);
  });
});

describe("groupProject", () => {
  const tasks = [
    task("late", "lux", "2026-12-10"),
    task("today", "lux", "2026-12-15"),
    task("sat", "lux", "2026-12-19"),
    task("jan", "lux", "2027-01-05"),
    task("someday", "lux", null),
    task("other-project", "home", "2026-12-15"),
  ];

  it("shows one project by date, then Later and No date", () => {
    const g = groupProject(tasks, "lux", NOW);
    expect(g.map((x) => x.label)).toEqual(["Overdue", "Today", "Sat 19 Dec", "Later", "No date"]);
    expect(g.flatMap((x) => x.tasks).map((t) => t.id)).not.toContain("other-project");
  });

  it("shows every project for All projects", () => {
    const g = groupProject(tasks, null, NOW);
    expect(g.find((x) => x.key === "today")!.tasks.map((t) => t.id).sort()).toEqual(["other-project", "today"]);
  });

  it("counts open tasks per project", () => {
    expect(projectCounts(tasks).get("lux")).toBe(5);
    expect(projectCounts(tasks).get("home")).toBe(1);
  });
});

describe("row text in the new views", () => {
  it("a Later row says its day", () => {
    expect(dueText(task("x", "lux", "2027-01-05T09:30:00"), "later")).toBe("Tue 5 Jan 9:30 AM");
  });

  it("leaves the project out where the view already names it", () => {
    const t = task("x", "lux", null, 4);
    expect(rowMeta(t, "nodate", PROJECTS)).toEqual(["Luxvps", "P1"]);
    expect(rowMeta(t, "nodate", PROJECTS, false)).toEqual(["P1"]);
  });
});

describe("adding a task in each view", () => {
  const none = { due: null, prio: null, projectId: null };

  it("Upcoming still puts an undated task on today", () => {
    expect(quickPatch("Call Sam", { hasDue: false }, none, quickFallback({ kind: "upcoming" }))).toEqual({ dueString: "today" });
  });

  it("No date leaves it undated", () => {
    expect(quickPatch("Call Sam", { hasDue: false }, none, quickFallback({ kind: "nodate" }))).toEqual({});
  });

  it("a project view puts it in that project, with no date", () => {
    expect(quickPatch("Call Sam", { hasDue: false }, none, quickFallback({ kind: "project", projectId: "lux" }))).toEqual({
      projectId: "lux",
    });
  });

  it("a picked project or a typed #Project wins over the view", () => {
    const fb = quickFallback({ kind: "project", projectId: "lux" });
    expect(quickPatch("Call Sam", { hasDue: false }, { ...none, projectId: "home" }, fb).projectId).toBe("home");
    expect(quickPatch("Call Sam #Home", { hasDue: false }, none, fb).projectId).toBeUndefined();
  });

  it("a picked date still wins in No date", () => {
    expect(quickPatch("Call Sam", { hasDue: false }, { ...none, due: "tomorrow" }, quickFallback({ kind: "nodate" }))).toEqual({
      dueString: "tomorrow",
    });
  });
});
