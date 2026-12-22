import { describe, expect, it } from "vitest";
import { arrange, buildDotTasks, planMinutes, stepBack, toFront } from "./dotTasks";
import type { RankedTask, TodayTask } from "./todayRank";

const task = (id: string, content: string, extra: Partial<TodayTask> = {}): TodayTask =>
  ({ id, content, project: "", priority: 1, due: null, deadline: null, labels: [], minutes: null, parentId: null, ...extra }) as TodayTask;
const ranked = (id: string, title: string, extra: Partial<TodayTask> = {}): RankedTask =>
  ({ task: task(id, title, extra), title, reason: "" }) as unknown as RankedTask;
const line = (text: string, done = false) => ({ text, key: text.toLowerCase(), done, fromApp: false, path: [0, 0] });
const base = { focus: null, kept: [], asleep: [], lines: [], ranked: [] as RankedTask[], three: [], all: [], own: [], typed: [], why: () => "", firstStep: () => undefined };

describe("which task comes first", () => {
  it("Today's 3 in their order, then the rest", () => {
    const list = buildDotTasks({ ...base, ranked: [ranked("1", "One"), ranked("2", "Two"), ranked("3", "Three")], three: ["3", "1"] });
    expect(list.map((t) => t.key)).toEqual(["t:3", "t:1", "t:2"]);
  });
  it("the user's own list wins, and a line that is a Todoist task shows once", () => {
    const list = buildDotTasks({
      ...base,
      lines: [line("Call the plumber"), line("Book the dentist")],
      ranked: [ranked("1", "Write the page"), ranked("2", "Book the dentist", { minutes: 5 })],
      three: ["1"],
    });
    expect(list.map((t) => t.title)).toEqual(["Call the plumber", "Book the dentist", "Write the page"]);
    expect(list[1].minutes).toBe(5);
    expect(list[1].source).toBe("line");
  });
  it("the focus line comes before everything", () => {
    const list = buildDotTasks({ ...base, focus: { text: "Fix the door", path: [0, 1] }, lines: [line("Call Sam"), line("Fix the door")] });
    expect(list.map((t) => t.title)).toEqual(["Fix the door", "Call Sam"]);
  });
  it("a line worked on before stays, also when it is in no list of today", () => {
    const list = buildDotTasks({ ...base, kept: [{ text: "Write the offer", path: [3, 0] }], ranked: [ranked("1", "One")] });
    expect(list.map((t) => t.title)).toEqual(["Write the offer", "One"]);
  });
  it("a Todoist task whose line was finished today doesn't come back as the next one", () => {
    const list = buildDotTasks({ ...base, asleep: ["1"], ranked: [ranked("1", "One"), ranked("2", "Two")] });
    expect(list.map((t) => t.title)).toEqual(["Two"]);
  });
  it("open subtasks are the moves", () => {
    const list = buildDotTasks({
      ...base,
      ranked: [ranked("1", "Reply")],
      all: [task("1", "Reply"), task("5", "Open her email", { parentId: "1" }), task("6", "Write back", { parentId: "1" })],
    });
    expect(list[0].steps).toEqual(["Open her email", "Write back"]);
  });
  it("own list: open ones only", () => {
    const list = buildDotTasks({ ...base, own: [{ id: "a", text: "Done one", done: true }, { id: "b", text: " Open one ", done: false }] });
    expect(list.map((t) => [t.key, t.title])).toEqual([["o:b", "Open one"]]);
  });
});

describe("the order the user left them in", () => {
  const t = (...keys: string[]) => keys.map((key) => ({ key }));
  const keys = (l: { key: string }[]) => l.map((x) => x.key).join("");
  it("nothing changed: as they come", () => expect(keys(arrange(t("a", "b", "c"), []))).toBe("abc"));
  it("keeps the pick on top when the list is ranked again", () => expect(keys(arrange(t("c", "a", "b"), ["b", "a", "c"]))).toBe("bac"));
  it("a new task slots in, never on top", () => {
    expect(keys(arrange(t("n", "a", "b"), ["b", "a"]))).toBe("bna");
    expect(keys(arrange(t("a", "n", "b"), ["b", "a"]))).toBe("ban");
  });
  it("finished ones drop out", () => expect(keys(arrange(t("a", "c"), ["b", "a", "c"]))).toBe("ac"));
  it("something else keeps the first one close", () => {
    expect(stepBack(["a", "b", "c", "d"])).toEqual(["b", "c", "a", "d"]);
    expect(stepBack(["a", "b"])).toEqual(["b", "a"]);
    expect(stepBack(["a"])).toEqual(["a"]);
  });
  it("do this now", () => expect(toFront(["a", "b", "c"], "c")).toEqual(["c", "a", "b"]));
});

describe("how long", () => {
  it.each([[null, 10], [0, 10], [2, 5], [5, 5], [12, 10], [25, 25], [45, 45], [120, 60]])("%s gives %s", (m, want) => {
    expect(planMinutes(m)).toBe(want);
  });
});
