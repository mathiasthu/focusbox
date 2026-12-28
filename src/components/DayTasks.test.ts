import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ListTask } from "../lib/todoistTasks";
import { DayText, dayTaskOrder } from "./DayTaskContent";
import TaskDetail from "./TaskDetail";
import TasksTab from "./TasksTab";

const now = new Date(2027, 0, 3, 9).getTime();
const projects = [{ id: "p", name: "Kitchen" }];
const first: ListTask = {
  id: "cake", content: "Plan **dessert**", description: "Check the **recipe**.",
  due: { date: "2027-01-03T13:00:00", string: null, recurring: false },
  projectId: "p", priority: 3, parentId: null,
};
const second = { ...first, id: "pie", content: "Bake", due: { ...first.due!, date: "2027-01-04" } };
const child = { ...first, id: "fill", content: "Find berries", parentId: "cake", due: null };
const tasks = [first, second, child];
const shared = {
  task: first, projects, subtasks: [child], blocked: [],
  onClose() {}, onComplete() {}, onSaved() {}, onDelete() {}, onChildrenChanged() {},
};

describe("Whole day tasks", () => {
  it("uses the opened list's visible order, excluding removed and blocked neighbours", () => {
    const order = ["pie", "old", "cake", "fill"];
    expect(dayTaskOrder(order, "cake", tasks, [])).toEqual(["pie", "cake", "fill"]);
    expect(dayTaskOrder(order, "cake", tasks, ["pie", "cake"])).toEqual(["cake", "fill"]);
    expect(dayTaskOrder(order, "cake", [first], [])).toEqual(["cake"]);
  });

  it("keeps user text literal around bold spans", () => {
    const html = renderToStaticMarkup(createElement(DayText, { text: "<b> **one** & **two** **unfinished" }));
    expect(html).toBe("&lt;b&gt; <strong>one</strong> &amp; <strong>two</strong> **unfinished");
  });

  it("uses supplied tasks for dates, bold titles and open counts without changing the dock", () => {
    const props = { now, kept: { current: { tasks, projects } }, onChanged() {} };
    const day = renderToStaticMarkup(createElement(TasksTab, { ...props, wholeDay: true }));
    expect(day).toContain("Plan <strong>dessert</strong>");
    expect(day).toContain("1:00 PM");
    expect(day).toContain("Tomorrow");
    expect(day).toContain("1 open subtask");
    expect(day.indexOf("Add task")).toBeLessThan(day.indexOf("Upcoming"));
    expect(day).not.toContain("recipe");
    const dock = renderToStaticMarkup(createElement(TasksTab, props));
    expect(dock).toContain("Plan **dessert**");
    expect(dock).toContain("Check the **recipe**.");
    expect(dock).not.toContain("day-task-list");
    expect(dock.indexOf("Add task")).toBeGreaterThan(dock.indexOf("Upcoming"));
  });

  it("puts real controls and boundary-aware navigation inline, leaving the dock dialog intact", () => {
    const day = { direction: 0, order: ["cake", "pie"], go() {} };
    const html = renderToStaticMarkup(createElement(TaskDetail, { ...shared, day }));
    expect(html).toContain("<article");
    expect(html).not.toContain("<dialog");
    expect(html).not.toContain("data-day-guard");
    expect(html).toMatch(/aria-label="Previous task" disabled/);
    expect(html).toMatch(/aria-label="Next task">/);
    expect(html).toContain("1 of 2");
    expect(html).toContain("Back to tasks");
    expect(html).toContain("Check the <strong>recipe</strong>.");
    expect(html).toContain('aria-label="Priority: Priority 2"');
    expect(html).toContain("1 open");
    expect(html).toContain("Write a comment");
    const dock = renderToStaticMarkup(createElement(TaskDetail, shared));
    expect(dock).toContain("<dialog");
    expect(dock).toContain("Check the **recipe**.");
    expect(dock).not.toContain("data-day-back");
  });
});
