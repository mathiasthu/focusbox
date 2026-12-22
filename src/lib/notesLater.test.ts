import { describe, expect, it } from "vitest";
import { addThought, focusedLine, focusLine, setLineDone } from "./notesLater";
import { noteChecklistItems } from "./mobileNotes";
import { planLines } from "./notesPlan";
import { textOf } from "./notesThree";
import type { NotesDoc } from "./store";

const p = (t: string) => ({ type: "paragraph", content: t ? [{ type: "text", text: t }] : undefined });
const h = (t: string) => ({ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: t }] });
const doc = (...content: unknown[]) => ({ type: "doc", content }) as unknown as NotesDoc;
const words = (d: NotesDoc) => ((d as { content?: unknown[] }).content ?? []).map((n) => textOf(n));

const li = (t: string, sub: string[] = [], focused = false): object => ({
  type: "listItem",
  attrs: { focused },
  content: [p(t), ...(sub.length ? [{ type: "bulletList", content: sub.map((s) => li(s)) }] : [])],
});
const ul = (...content: unknown[]) => ({ type: "bulletList", content });
const state = (d: NotesDoc) => noteChecklistItems(d).map((i) => `${i.done ? "x" : "-"} ${i.text}`);

describe("the line that is being worked on", () => {
  it("is the line alone, without the points under it", () => {
    const d = doc(ul(li("Write the offer", ["Open the doc", "Write the price"], true), li("Gym")));
    expect(focusedLine(d)).toEqual({ text: "Write the offer", key: "write the offer", done: false, path: [0, 0] });
    expect(state(setLineDone(d, "write the offer", true))[0]).toBe("x Write the offer");
  });
  it("two lines with the same words: the right one is crossed off and brought back", () => {
    const d = doc(ul(li("Gym")), p("Tomorrow"), ul(li("Gym"), li("Shop")));
    const marked = focusLine(d, "gym", [2, 0]);
    expect(focusedLine(marked)?.path).toEqual([2, 0]);
    expect(state(setLineDone(marked, "gym", true))).toEqual(["- Gym", "x Gym", "- Shop"]);
    expect(state(setLineDone(d, "gym", true, [2, 0]))).toEqual(["- Gym", "x Gym", "- Shop"]);
    expect(state(setLineDone(setLineDone(d, "gym", true, [2, 0]), "gym", false, [2, 0]))).toEqual(["- Gym", "- Gym", "- Shop"]);
  });
  it("one mark at a time, and nothing happens for a line that is gone", () => {
    const d = doc(ul(li("A", [], true), li("B")));
    expect(focusedLine(focusLine(d, "b"))?.text).toBe("B");
    expect(focusLine(d, "nope")).toBe(d);
    expect(setLineDone(d, "nope", true)).toBe(d);
  });
});

describe("saving a thought", () => {
  it("starts a Later list at the end", () => {
    expect(words(addThought(doc(h("Today"), p("Call Sam"), p("")), " Look up  a desk "))).toEqual(["Today", "Call Sam", "Later", "Look up a desk"]);
  });
  it("adds to the one that is there, before what comes after it", () => {
    const d = doc(h("Later"), p("One"), p(""), h("Shopping"), p("Milk"));
    expect(words(addThought(d, "Two"))).toEqual(["Later", "One", "Two", "", "Shopping", "Milk"]);
  });
  it("works on empty notes and ignores empty words", () => {
    expect(words(addThought(null, "Hi"))).toEqual(["Later", "Hi"]);
    const d = doc(p("a"));
    expect(addThought(d, "  ")).toBe(d);
  });
  it("is not a task: it stays out of today's own list", () => {
    expect(planLines(addThought(doc(p("a")), "Buy a desk"), "Tue 22 Dec")).toEqual([]);
  });
});
