import { describe, expect, it } from "vitest";
import {
  buildItem,
  checkedMap,
  cleanStep,
  dateHeadingText,
  diffChecked,
  findTodayBlock,
  headingLevelFor,
  locateTask,
  missingTasks,
  parseSteps,
  planInsert,
  stepsUserPrompt,
  textOf,
  type Json,
  type ThreeTask,
} from "./notesThree";

const H = "Tuesday 15 December";
const t = (id: string, title: string, steps: string[] = []): ThreeTask => ({
  id,
  title,
  steps: steps.map((s, i) => ({ text: s, todoistId: `${id}s${i}` })),
});
const heading = (text: string, level = 2): Json => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
const p = (text: string): Json => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
const bullets = (...titles: string[]): Json => ({
  type: "bulletList",
  content: titles.map((x) => ({ type: "listItem", content: [p(x)] })),
});
const doc = (...content: Json[]): Json => ({ type: "doc", content });

describe("dateHeadingText", () => {
  it("is weekday, day, month in English", () => {
    expect(dateHeadingText(new Date(2026, 11, 15))).toBe("Tuesday 15 December");
    expect(dateHeadingText(new Date(2026, 0, 1))).toBe("Thursday 1 January");
  });
});

describe("planInsert", () => {
  it("puts a heading and the bullets at the top of an empty note", () => {
    const plan = planInsert(doc(p("")), H, [t("a", "Alpha"), t("b", "Beta")]);
    expect(plan.kind).toBe("insert");
    if (plan.kind !== "insert") return;
    expect(plan.at).toBe(0);
    expect(plan.nodes[0]).toEqual(heading(H, 2));
    const list = plan.nodes[1] as Json;
    expect(list.type).toBe("bulletList");
    expect((list.content as Json[]).map((i) => textOf(i))).toEqual(["Alpha", "Beta"]);
  });

  it("goes in front of whatever is there, without touching it", () => {
    const d = doc(heading("Plan", 1), p("hello"));
    const before = JSON.stringify(d);
    const plan = planInsert(d, H, [t("a", "Alpha")]);
    expect(plan).toMatchObject({ kind: "insert", at: 0 });
    expect(JSON.stringify(d)).toBe(before);
    if (plan.kind === "insert") expect((plan.nodes[0].attrs as Json).level).toBe(1);
  });

  it("uses level 2 when the notes have no heading yet", () => {
    expect(headingLevelFor(doc(p("x")))).toBe(2);
    expect(headingLevelFor(doc(p("x"), heading("Later", 1)))).toBe(1);
    expect(headingLevelFor(doc(heading("Deep", 4)))).toBe(2);
  });

  it("does nothing when all tasks are already under today's heading", () => {
    const d = doc(heading(H), bullets("Alpha", "beta  "), p("mine"));
    expect(planInsert(d, H, [t("a", "Alpha"), t("b", "Beta")])).toEqual({ kind: "none" });
  });

  it("adds only the missing tasks at the end of the existing list", () => {
    const d = doc(heading(H), bullets("Alpha"), p("mine"));
    const plan = planInsert(d, H, [t("a", "Alpha"), t("b", "Beta", ["one", "two"])]);
    expect(plan.kind).toBe("append");
    if (plan.kind !== "append") return;
    expect(plan.listIndex).toBe(1);
    expect(plan.items).toHaveLength(1);
    expect(textOf((plan.items[0].content as Json[])[0])).toBe("Beta");
  });

  it("adds a list under today's heading when something else follows it", () => {
    const d = doc(heading(H), p("a note"));
    const plan = planInsert(d, H, [t("a", "Alpha")]);
    expect(plan).toMatchObject({ kind: "insert", at: 1 });
  });

  it("finds the list below a blank line or a note, and does not duplicate", () => {
    const d = doc(heading(H), p(""), bullets("Alpha"), p("mine"));
    expect(findTodayBlock(d, H)).toEqual({ headingIndex: 0, listIndexes: [2] });
    expect(planInsert(d, H, [t("a", "Alpha")])).toEqual({ kind: "none" });
    const plan = planInsert(d, H, [t("a", "Alpha"), t("b", "Beta")]);
    expect(plan).toMatchObject({ kind: "append", listIndex: 2 });
    expect(missingTasks(d, H, [{ title: "Alpha" }, { title: "Beta" }])).toEqual([{ title: "Beta" }]);
    expect(locateTask(d, H, "Alpha")).toEqual({ listIndex: 2, itemIndex: 0 });
  });

  it("looks in every list of the section but stops at the next heading", () => {
    const d = doc(heading(H), bullets("Alpha"), p("x"), bullets("Beta"), heading("Later"), bullets("Gamma"));
    expect(findTodayBlock(d, H)?.listIndexes).toEqual([1, 3]);
    expect(planInsert(d, H, [t("a", "Alpha"), t("b", "Beta")])).toEqual({ kind: "none" });
    expect(missingTasks(d, H, [{ title: "Gamma" }])).toEqual([{ title: "Gamma" }]);
  });

  it("does not take a heading for another day, or one that is not first", () => {
    expect(findTodayBlock(doc(heading("Monday 14 December"), bullets("Alpha")), H)).toBeNull();
    expect(findTodayBlock(doc(p("x"), heading(H), bullets("Alpha")), H)).toBeNull();
    const plan = planInsert(doc(p("x"), heading(H), bullets("Alpha")), H, [t("a", "Alpha")]);
    expect(plan).toMatchObject({ kind: "insert", at: 0 });
  });

  it("matches the heading ignoring case and spacing", () => {
    expect(findTodayBlock(doc(heading("  tuesday  15 december ")), H)).toEqual({ headingIndex: 0, listIndexes: [] });
  });

  it("ignores tasks with an empty title", () => {
    expect(planInsert(doc(p("")), H, [t("a", "  ")])).toEqual({ kind: "none" });
  });
});

describe("buildItem", () => {
  it("nests a checklist of unticked steps that remember their ids", () => {
    const item = buildItem(t("a", "Alpha", ["Open it", "Fix it"]));
    const [title, list] = item.content as Json[];
    expect(textOf(title)).toBe("Alpha");
    expect(list.type).toBe("taskList");
    const steps = list.content as Json[];
    expect(steps.map((s) => s.type)).toEqual(["taskItem", "taskItem"]);
    expect(steps[0].attrs).toEqual({ checked: false, todoistId: "as0" });
    expect(textOf(steps[1])).toBe("Fix it");
  });

  it("has no checklist without steps", () => {
    expect((buildItem(t("a", "Alpha")).content as Json[]).length).toBe(1);
  });

  it("keeps a step without an id as a plain checkbox", () => {
    const item = buildItem({ id: "a", title: "Alpha", steps: [{ text: "x", todoistId: null }] });
    const step = ((item.content as Json[])[1].content as Json[])[0];
    expect((step.attrs as Json).todoistId).toBeNull();
  });
});

describe("missingTasks / locateTask", () => {
  const d = doc(heading(H), bullets("Alpha", "Beta"));
  it("lists what is not under the heading yet", () => {
    expect(missingTasks(d, H, [{ title: "alpha" }, { title: "Gamma" }])).toEqual([{ title: "Gamma" }]);
    expect(missingTasks(doc(p("x")), H, [{ title: "A" }])).toEqual([{ title: "A" }]);
  });
  it("finds a task's bullet", () => {
    expect(locateTask(d, H, "Beta")).toEqual({ listIndex: 1, itemIndex: 1 });
    expect(locateTask(d, H, "Nope")).toBeNull();
    expect(locateTask(doc(p("x")), H, "Beta")).toBeNull();
  });
});

describe("parseSteps", () => {
  const known = new Set(["a", "b"]);
  it("reads steps for known ids", () => {
    const r = parseSteps(JSON.stringify({ tasks: [{ id: "a", steps: ["Open it", "Fix it", "Send it"] }, { id: "x", steps: ["no", "no"] }] }), known);
    expect([...r.keys()]).toEqual(["a"]);
    expect(r.get("a")).toEqual(["Open it", "Fix it", "Send it"]);
  });
  it("cuts to 4, drops duplicates and list markers", () => {
    const r = parseSteps(JSON.stringify({ tasks: [{ id: "a", steps: ["1. One", "- one", "Two", "* Three", "Four", "Five"] }] }), known);
    expect(r.get("a")).toEqual(["One", "Two", "Three", "Four"]);
  });
  it("gives no steps when fewer than 2 are usable", () => {
    expect(parseSteps(JSON.stringify({ tasks: [{ id: "a", steps: ["Only one", "  "] }] }), known).size).toBe(0);
  });
  it("survives junk", () => {
    expect(parseSteps("", known).size).toBe(0);
    expect(parseSteps("not json", known).size).toBe(0);
    expect(parseSteps('{"tasks": 5}', known).size).toBe(0);
    expect(parseSteps('{"tasks": [null, 3, {"id": "a", "steps": "x"}]}', known).size).toBe(0);
    expect(parseSteps('Here: {"tasks": [{"id":"b","steps":["a b","c d"]}]} ok', known).get("b")).toEqual(["a b", "c d"]);
  });
  it("takes the first entry when an id repeats", () => {
    const r = parseSteps(JSON.stringify({ tasks: [{ id: "a", steps: ["x1", "x2"] }, { id: "a", steps: ["y1", "y2"] }] }), known);
    expect(r.get("a")).toEqual(["x1", "x2"]);
  });
});

describe("prompts and steps text", () => {
  it("keeps a title with pipes and newlines on one row", () => {
    const line = stepsUserPrompt({
      id: "a", content: "Do\nthis | that", project: "", priority: 1, due: null, deadline: null, labels: [], minutes: null, parentId: null,
    }).split("\n")[1];
    expect(line).toBe("a | Do this that | -");
  });
  it("cleans a step", () => {
    expect(cleanStep("  2)  Open   the file ")).toBe("Open the file");
    expect(cleanStep("[ ] Open it")).toBe("Open it");
    expect(cleanStep(7)).toBe("");
    expect(cleanStep("x".repeat(500)).length).toBe(120);
  });
  it("never leaves half an emoji: the notes would stop saving", () => {
    const half = (s: string) => /\\ud[89a-f]/i.test(JSON.stringify(s));
    for (let n = 117; n < 122; n++) {
      expect(half(cleanStep(`${"x".repeat(n)}😀 more`))).toBe(false);
      expect(half(stepsUserPrompt({
        id: "a", content: `${"x".repeat(n + 20)}😀 more`, project: "", priority: 1, due: null, deadline: null, labels: [], minutes: null, parentId: null,
      }))).toBe(false);
    }
    expect(cleanStep(`${"x".repeat(118)}😀 more`)).toBe(`${"x".repeat(118)}😀`);
    expect(cleanStep("Call \uD83D Sam")).toBe("Call \uFFFD Sam");
  });
});

describe("ticks", () => {
  const item = (id: string | null, checked: boolean): Json => ({ type: "taskItem", attrs: { checked, todoistId: id }, content: [p("s")] });
  const d = (...items: Json[]): Json => doc({ type: "taskList", content: items });

  it("maps ticks by Todoist id and ignores plain checkboxes", () => {
    const m = checkedMap(d(item("1", true), item("2", false), item(null, true)));
    expect([...m]).toEqual([["1", true], ["2", false]]);
  });
  it("counts a duplicated id as ticked only when every copy is", () => {
    expect(checkedMap(d(item("1", true), item("1", false))).get("1")).toBe(false);
    expect(checkedMap(d(item("1", true), item("1", true))).get("1")).toBe(true);
  });
  it("reports only ticks that changed", () => {
    const prev = checkedMap(d(item("1", false), item("2", true), item("3", false)));
    const next = checkedMap(d(item("1", true), item("2", false), item("3", false), item("4", true)));
    expect(diffChecked(prev, next)).toEqual([{ id: "1", checked: true }, { id: "2", checked: false }]);
  });
  it("a step removed from the notes is no change", () => {
    expect(diffChecked(checkedMap(d(item("1", false))), checkedMap(d()))).toEqual([]);
  });
});
