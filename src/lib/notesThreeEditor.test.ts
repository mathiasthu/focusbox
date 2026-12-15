import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import { EditorState } from "@tiptap/pm/state";
import { Node as PMNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { StepTaskItem } from "./stepTaskItem";
import { FocusedLine } from "./focusedLineExtension";
import { applyExternalDoc, applyPlan, attachStepIds, cursorPos } from "./notesThreeEditor";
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

describe("attachStepIds", () => {
  const plain = (t: ThreeTask): ThreeTask => ({ ...t, steps: t.steps.map((s) => ({ ...s, todoistId: null })) });
  const entry = (t: ThreeTask) => ({ title: t.title, steps: t.steps.map((s) => ({ text: s.text, id: `sub-${s.text}` })) });
  const idsOf = (e: ReturnType<typeof fake>) => {
    const out: (string | null)[] = [];
    e.state.doc.descendants((n) => {
      if (n.type.name === "taskItem") out.push(n.attrs.todoistId);
    });
    return out;
  };

  it("writes the ids into the inserted lines in one transaction kept out of the undo history", () => {
    const a = plain(task("a", "Alpha")), b = plain(task("b", "Beta"));
    const e = fake({ type: "doc", content: [p("")] });
    applyPlan(asEditor(e), planInsert(e.getJSON(), H, [a, b]));
    expect(idsOf(e)).toEqual([null, null, null, null]);
    const seen: unknown[] = [];
    const dispatch = e.view.dispatch;
    e.view.dispatch = (tr) => {
      seen.push(tr.getMeta("addToHistory"));
      dispatch(tr);
    };
    const res = attachStepIds(asEditor(e), H, [entry(a), entry(b)]);
    expect(seen).toEqual([false]);
    expect(res.leftover).toEqual([]);
    expect(res.attached.length).toBe(4);
    expect(idsOf(e)).toEqual(["sub-Alpha step 1", "sub-Alpha step 2", "sub-Beta step 1", "sub-Beta step 2"]);
  });

  it("reports ids whose line was edited or removed meanwhile, and reports ticked lines", () => {
    const a = plain(task("a", "Alpha"));
    const e = fake({ type: "doc", content: [p("")] });
    applyPlan(asEditor(e), planInsert(e.getJSON(), H, [a]));
    // user ticks step 1 and rewrites step 2 while the subtasks are being created
    const json = e.getJSON();
    const steps = ((((json.content as Json[])[1].content as Json[])[0].content as Json[])[1].content as Json[]);
    (steps[0].attrs as Json).checked = true;
    ((steps[1].content as Json[])[0].content as Json[])[0].text = "my own words";
    const e2 = fake(json);
    const res = attachStepIds(asEditor(e2), H, [entry(a)]);
    expect(res.attached).toEqual([{ id: "sub-Alpha step 1", checked: true }]);
    expect(res.leftover).toEqual(["sub-Alpha step 2"]);
    expect(idsOf(e2)).toEqual(["sub-Alpha step 1", null]);
  });

  it("leaves everything over when the bullet is gone, and dispatches nothing", () => {
    const a = plain(task("a", "Alpha"));
    const e = fake({ type: "doc", content: [p("nothing here")] });
    const res = attachStepIds(asEditor(e), H, [entry(a)]);
    expect(res.attached).toEqual([]);
    expect(res.leftover.length).toBe(2);
    expect(e.transactions).toBe(0);
  });
});

describe("applyExternalDoc", () => {
  const ed = (focused: boolean, shown: unknown) => {
    const state = { shown, sets: 0 };
    return {
      state,
      isFocused: focused,
      get isEmpty() { return state.shown == null; },
      getJSON: () => state.shown,
      commands: { setContent: (c: unknown) => { state.shown = c; state.sets++; } },
    };
  };
  const merged = { type: "doc", content: [p("merged")] };
  const old = { type: "doc", content: [p("old")] };

  it("does not touch the editor or move the baseline while the editor is focused", () => {
    const e = ed(true, old);
    let baseline: unknown = "unset";
    expect(applyExternalDoc(e, merged, (d) => (baseline = d))).toBe(false);
    expect(e.state.sets).toBe(0);
    expect(baseline).toBe("unset");
  });
  it("applies the doc and moves the baseline to it when not focused", () => {
    const e = ed(false, old);
    let baseline: unknown = "unset";
    expect(applyExternalDoc(e, merged, (d) => (baseline = d))).toBe(true);
    expect(e.state.shown).toEqual(merged);
    expect(baseline).toEqual(merged);
  });
  it("does nothing when the editor already shows the doc", () => {
    const e = ed(false, merged);
    let calls = 0;
    expect(applyExternalDoc(e, merged, () => calls++)).toBe(false);
    expect(calls).toBe(0);
  });
});
