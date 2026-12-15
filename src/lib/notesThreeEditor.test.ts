import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import { EditorState } from "@tiptap/pm/state";
import { Node as PMNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { StepTaskItem } from "./stepTaskItem";
import { FocusedLine } from "./focusedLineExtension";
import { applyPlan, cursorPos } from "./notesThreeEditor";
import { locateTask, planInsert, type Json, type ThreeTask } from "./notesThree";

const schema = getSchema([StarterKit.configure({ link: false }), TaskList, StepTaskItem.configure({ nested: true }), FocusedLine]);
const H = "Tuesday 15 December";
const p = (text: string): Json => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
const heading = (text: string, level = 2): Json => ({ type: "heading", attrs: { level }, content: [{ type: "text", text }] });
const bullets = (...titles: string[]): Json => ({ type: "bulletList", content: titles.map((x) => ({ type: "listItem", content: [p(x)] })) });
const task = (id: string, title: string, n = 2): ThreeTask => ({
  id,
  title,
  steps: Array.from({ length: n }, (_, i) => ({ text: `${title} step ${i + 1}`, todoistId: `${id}-${i}` })),
});

/** The part of Editor that applyPlan uses, over a plain ProseMirror state: no DOM needed. */
function fake(json: Json) {
  const ed = {
    state: EditorState.create({ doc: PMNode.fromJSON(schema, json) }),
    schema,
    transactions: 0,
    view: {
      dispatch(tr: Parameters<EditorState["apply"]>[0]) {
        ed.state = ed.state.apply(tr);
        ed.transactions++;
      },
    },
    getJSON: () => ed.state.doc.toJSON() as Json,
  };
  return ed;
}
const asEditor = (e: ReturnType<typeof fake>) => e as unknown as Editor;
const tops = (e: ReturnType<typeof fake>) => (e.state.doc.toJSON().content as Json[]).map((n) => `${n.type}`);

describe("applyPlan", () => {
  it("inserts heading and bullets at the top in one transaction, keeping the rest", () => {
    const e = fake({ type: "doc", content: [heading("Plan", 1), p("my line")] });
    const before = JSON.stringify((e.getJSON().content as Json[]));
    expect(applyPlan(asEditor(e), planInsert(e.getJSON(), H, [task("a", "Alpha"), task("b", "Beta")]))).toBe(true);
    expect(e.transactions).toBe(1);
    expect(tops(e)).toEqual(["heading", "bulletList", "heading", "paragraph"]);
    expect(JSON.stringify((e.getJSON().content as Json[]).slice(2))).toBe(before);
    const first = (e.getJSON().content as Json[])[1];
    const item = (first.content as Json[])[0];
    const steps = ((item.content as Json[])[1].content as Json[]);
    expect(steps.map((s) => (s.attrs as Json).todoistId)).toEqual(["a-0", "a-1"]);
  });

  it("adds only the missing tasks at the end of the existing list", () => {
    const e = fake({ type: "doc", content: [heading(H), bullets("Alpha"), p("mine")] });
    expect(applyPlan(asEditor(e), planInsert(e.getJSON(), H, [task("a", "Alpha"), task("b", "Beta"), task("c", "Gamma")]))).toBe(true);
    expect(e.transactions).toBe(1);
    const list = (e.getJSON().content as Json[])[1];
    const titles = (list.content as Json[]).map((i) => ((i.content as Json[])[0].content as Json[])[0].text);
    expect(titles).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(tops(e)).toEqual(["heading", "bulletList", "paragraph"]);
    // a second run finds nothing to add
    expect(planInsert(e.getJSON(), H, [task("a", "Alpha"), task("b", "Beta"), task("c", "Gamma")])).toEqual({ kind: "none" });
  });

  it("appends into the list below a blank line", () => {
    const e = fake({ type: "doc", content: [heading(H), p(""), bullets("Alpha"), p("mine")] });
    expect(applyPlan(asEditor(e), planInsert(e.getJSON(), H, [task("a", "Alpha"), task("b", "Beta")]))).toBe(true);
    expect(tops(e)).toEqual(["heading", "paragraph", "bulletList", "paragraph"]);
    expect(((e.getJSON().content as Json[])[2].content as Json[]).length).toBe(2);
  });

  it("puts a list under a heading that has none", () => {
    const e = fake({ type: "doc", content: [heading(H), p("note")] });
    expect(applyPlan(asEditor(e), planInsert(e.getJSON(), H, [task("a", "Alpha")]))).toBe(true);
    expect(tops(e)).toEqual(["heading", "bulletList", "paragraph"]);
  });

  it("does nothing for an empty plan", () => {
    const e = fake({ type: "doc", content: [p("x")] });
    expect(applyPlan(asEditor(e), { kind: "none" })).toBe(false);
    expect(e.transactions).toBe(0);
  });
});

describe("cursorPos", () => {
  it("is the end of the task's last step, or of its own line without steps", () => {
    const e = fake({ type: "doc", content: [p("")] });
    applyPlan(asEditor(e), planInsert(e.getJSON(), H, [task("a", "Alpha", 3), task("b", "Beta", 0), task("c", "Gamma", 2)]));
    const text = (pos: number) => e.state.doc.textBetween(Math.max(0, pos - 20), pos, "|");
    for (const [title, tail] of [["Alpha", "Alpha step 3"], ["Beta", "Beta"], ["Gamma", "Gamma step 2"]] as const) {
      const loc = locateTask(e.getJSON(), H, title)!;
      const pos = cursorPos(e.state.doc, loc);
      expect(pos).toBeGreaterThan(0);
      expect(text(pos).endsWith(tail)).toBe(true);
      expect(e.state.doc.resolve(pos).parent.isTextblock).toBe(true);
    }
  });
  it("is -1 for a bullet that is not there", () => {
    const e = fake({ type: "doc", content: [heading(H), bullets("Alpha")] });
    expect(cursorPos(e.state.doc, { listIndex: 5, itemIndex: 0 })).toBe(-1);
    expect(cursorPos(e.state.doc, { listIndex: 1, itemIndex: 9 })).toBe(-1);
  });
});

describe("the todoistId attribute", () => {
  it("survives a JSON round trip and is not on a plain checkbox", () => {
    const e = fake({
      type: "doc",
      content: [{ type: "taskList", content: [{ type: "taskItem", attrs: { checked: false, todoistId: "x1" }, content: [p("a")] }, { type: "taskItem", attrs: { checked: true }, content: [p("b")] }] }],
    });
    const items = ((e.getJSON().content as Json[])[0].content as Json[]).map((i) => i.attrs as Json);
    expect(items[0].todoistId).toBe("x1");
    expect(items[1].todoistId).toBeNull();
    expect(items[1].checked).toBe(true);
  });
});
