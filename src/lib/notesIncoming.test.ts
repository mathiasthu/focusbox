import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import { AllSelection, EditorState, TextSelection } from "@tiptap/pm/state";
import { history, undo } from "@tiptap/pm/history";
import { Node as PMNode } from "@tiptap/pm/model";
import { StepTaskItem } from "./stepTaskItem";
import { FocusedLine } from "./focusedLineExtension";
import { canShow, plainDoc, replaceDoc, takeDoc } from "./notesIncoming";

type Json = Record<string, unknown>;
const schema = getSchema([StarterKit.configure({ link: false }), TaskList, StepTaskItem.configure({ nested: true }), FocusedLine]);
const p = (text = ""): Json => (text ? { type: "paragraph", content: [{ type: "text", text }] } : { type: "paragraph" });
const list = (...items: (string | Json[])[]): Json => ({
  type: "bulletList",
  content: items.map((x) => ({ type: "listItem", content: typeof x === "string" ? [p(x)] : x })),
});
const step = (text: string, checked: boolean, todoistId = "t1"): Json => ({ type: "taskItem", attrs: { checked, todoistId }, content: [p(text)] });
const doc = (...content: Json[]): Json => ({ type: "doc", content });
const node = (json: Json) => PMNode.fromJSON(schema, json);

/** A state with the cursor where "|" stands in the texts of `json` (two bars: marked text). */
function open(json: Json): EditorState {
  const bars: number[] = [];
  let state = EditorState.create({ doc: node(json), plugins: [history()] });
  for (;;) {
    let at = -1;
    state.doc.descendants((n, pos) => {
      if (at < 0 && n.isText && n.text!.includes("|")) at = pos + n.text!.indexOf("|");
    });
    if (at < 0) break;
    bars.push(at);
    state = state.apply(state.tr.delete(at, at + 1).setMeta("addToHistory", false));
  }
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, bars[0], bars[1] ?? bars[0])));
}
/** The line the cursor is in, with "|" at the cursor. */
function cursor(s: EditorState): string {
  const { $head } = s.selection;
  const t = $head.parent.textBetween(0, $head.parent.content.size, "", "¶");
  return `${t.slice(0, $head.parentOffset)}|${t.slice($head.parentOffset)}`;
}
function take(from: Json, to: Json): EditorState {
  const s = open(from);
  const tr = replaceDoc(s, node(to));
  const next = tr ? s.apply(tr) : s;
  expect(next.doc.eq(node(to))).toBe(true); // whatever happens to the cursor, the text is the new one
  return next;
}

describe("a note from another device goes into the open editor", () => {
  it("keeps a cursor at the end, in the middle and in a list", () => {
    expect(cursor(take(doc(p("Meeting notes|")), doc(p("Meeting notes"), p("call the bank"))))).toBe("Meeting notes|");
    expect(cursor(take(doc(p("Meeting| notes"), p("b")), doc(p("new first"), p("Meeting notes"), p("b"))))).toBe("Meeting| notes");
    expect(cursor(take(doc(list("one", "tw|o", "three")), doc(list("one", "two", "three", "four"))))).toBe("tw|o");
    expect(cursor(take(doc(p("a"), p("|")), doc(p("a"), p("b"), p())))).toBe("|");
  });
  it("stays on its line when the text changed above and below it", () => {
    const from = doc(p("top"), list("one", "tw|o", "three"), p("end"));
    const to = doc(p("top changed"), p("extra"), list("zero", "one", "two", "three!"), p("end"), p("more"));
    expect(cursor(take(from, to))).toBe("tw|o");
  });
  it("stays at the end of its line when that is where the change ends", () => {
    const s = take(doc(p("top"), p("last line|")), doc(p("top, phone"), p("last line"), p("WRITTEN ON THE PHONE")));
    expect(cursor(s)).toBe("last line|");
    expect(cursor(take(doc(p("a"), p("|")), doc(p("a"), p("b"), p("c"), p())))).toBe("|");
    // The other device wrote on in the same line: still at its end.
    expect(cursor(take(doc(p("Buy milk|")), doc(p("Buy milk and eggs"))))).toBe("Buy milk and eggs|");
  });
  it("finds its own line between lines that say the same", () => {
    const s = take(doc(p("top"), p("same"), p("sa|me"), p("end")), doc(p("top!"), p("same"), p("same"), p("end!")));
    expect(cursor(s)).toBe("sa|me");
    expect(s.selection.$head.index(0)).toBe(2);
  });
  it("stays at its words when its own line was changed too", () => {
    expect(cursor(take(doc(p("x"), p("Buy milk| today"), p("y")), doc(p("x1"), p("Buy milk and eggs today"), p("y1"))))).toBe("Buy milk| and eggs today");
    expect(cursor(take(doc(p("x"), p("Buy milk to|day"), p("y")), doc(p("x1"), p("Buy oat milk today"), p("y1"))))).toBe("Buy oat milk to|day");
    // The line is gone: some line in the same place, not an error.
    expect(cursor(take(doc(p("x"), p("gone|"), p("y")), doc(p("1"), p("22"), p("3"))))).toBe("22|");
  });
  it("counts a line break inside a line", () => {
    const br = (...t: string[]): Json => ({ type: "paragraph", content: t.flatMap((text, i) => (i ? [{ type: "hardBreak" }, { type: "text", text }] : [{ type: "text", text }])) });
    expect(cursor(take(doc(p("x"), br("one", "tw|o"), p("y")), doc(p("x1"), br("one", "two"), p("y1"))))).toBe("one¶tw|o");
  });
  it("copes with an emptied note and with repeated letters", () => {
    expect(cursor(take(doc(p("a|a")), doc(p("aaa"))))).toMatch(/^a+\|a*$/);
    expect(cursor(take(doc(p("abc|"), p("d")), doc(p())))).toBe("|");
  });
  it("is nothing at all when both are the same", () => {
    expect(replaceDoc(open(doc(p("a|b"))), node(doc(p("ab"))))).toBeNull();
  });

  it("keeps marked text marked only while it is still the same text", () => {
    const kept = take(doc(p("a |word| b")), doc(p("a word b"), p("new")));
    expect(kept.doc.textBetween(kept.selection.from, kept.selection.to)).toBe("word");
    // Everything marked, and a line from the other device in the middle: the next key must not wipe that line.
    expect(take(doc(p("|a"), p("b|")), doc(p("a"), p("from the phone"), p("b"))).selection.empty).toBe(true);
    const all = EditorState.create({ doc: node(doc(p("a"))) });
    const marked = all.apply(all.tr.setSelection(new AllSelection(all.doc)));
    expect(marked.apply(replaceDoc(marked, node(doc(p("a"), p("b"))))!).selection.empty).toBe(true);
  });

  it("stays out of Undo: that takes back the typing, not the other device's text", () => {
    let s = open(doc(p("mine|")));
    s = s.apply(s.tr.insertText(" typed"));
    s = s.apply(replaceDoc(s, node(doc(p("mine typed"), p("from the phone"))))!);
    undo(s, (tr) => (s = s.apply(tr)));
    expect(s.doc.eq(node(doc(p("mine"), p("from the phone"))))).toBe(true);
  });

  it("takes over a ticked step and a picked line, which change no words", () => {
    const s = take(doc(p("a|"), { type: "taskList", content: [step("one", false), step("two", false, "t2")] }), doc(p("a"), { type: "taskList", content: [step("one", true), step("two", false, "t2")] }));
    expect(cursor(s)).toBe("a|");
    const picked = doc({ type: "bulletList", content: [{ type: "listItem", attrs: { picked: "x1", focused: true }, content: [p("one")] }] });
    expect(cursor(take(doc(list("on|e")), picked))).toBe("on|e");
  });
});

describe("takeDoc", () => {
  const editor = (state: EditorState, composing = false) => {
    const ed = { schema, state, view: { composing, dispatch: (tr: Parameters<EditorState["apply"]>[0]) => void (ed.state = ed.state.apply(tr)) } };
    return ed as typeof ed & Parameters<typeof takeDoc>[0];
  };
  it("waits while a character is being composed, and leaves the text alone", () => {
    const ed = editor(open(doc(p("a|"))), true);
    expect(takeDoc(ed, doc(p("b")))).toBe(false);
    expect(ed.state.doc.textContent).toBe("a");
  });
  it("empties the page for an account without notes, composing or not", () => {
    const ed = editor(open(doc(p("someone else's|"))), true);
    expect(takeDoc(ed, null)).toBe(true);
    expect(ed.state.doc.textContent).toBe("");
  });
});

describe("a note with something this version doesn't know", () => {
  const newer = doc(p("years of notes"), { type: "photo", attrs: { src: "x" } }, list("a line", [p("another"), { type: "list2", content: [p("deep")] }]));
  it("can't be shown, while everything the editor opens today can", () => {
    expect(canShow(schema, null)).toBe(true);
    expect(canShow(schema, doc(p("a"), list("b")))).toBe(true);
    expect(canShow(schema, doc({ type: "listItem", content: [] }))).toBe(true); // odd, but it opens
    expect(canShow(schema, newer)).toBe(false);
    expect(canShow(schema, doc({ type: "paragraph", content: [{ type: "text", text: "a", marks: [{ type: "glow" }] }] }))).toBe(false);
  });
  it("gives all of its words to read", () => {
    const plain = plainDoc(newer);
    expect(canShow(schema, plain)).toBe(true);
    expect((plain.content as Json[]).map((n) => (n.content as Json[])[0].text)).toEqual(["years of notes", "a line", "another", "deep"]);
    expect(canShow(schema, plainDoc(doc({ type: "photo" })))).toBe(true);
  });
});
