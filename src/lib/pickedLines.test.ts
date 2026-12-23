import { describe, expect, it } from "vitest";
import { noteChecklistItems } from "./mobileNotes";
import { adoptLines, focusPicked, pickedLines, setPickedDone, tidyPicks, unpick } from "./pickedLines";
import type { NotesDoc } from "./store";

interface O { id?: string; done?: boolean; sub?: object[]; focused?: boolean; check?: boolean }
const li = (t: string, o: O = {}): object => ({
  type: o.check ? "taskItem" : "listItem",
  attrs: { focused: !!o.focused, picked: o.id ?? null, ...(o.check ? { checked: !!o.done } : {}) },
  content: [
    { type: "paragraph", content: t ? [{ type: "text", text: t, ...(o.done && !o.check ? { marks: [{ type: "strike" }] } : {}) }] : undefined },
    ...(o.sub ? [{ type: "bulletList", content: o.sub }] : []),
  ],
});
const ul = (...content: object[]) => ({ type: "bulletList", content });
const doc = (...content: object[]) => ({ type: "doc", content }) as unknown as NotesDoc;
const state = (d: NotesDoc) => noteChecklistItems(d).map((i) => `${i.done ? "x" : "-"} ${i.text}`);
const ids = (d: NotesDoc) => pickedLines(d).map((l) => `${l.id}:${l.text}${l.done ? " x" : ""}`);

describe("which lines are tasks", () => {
  it("only the ones with a pick, never by their words", () => {
    expect(ids(doc(ul(li("Gym"), li("Wifi code"), li("Gym", { id: "a" })), ul(li("Call", { id: "b", check: true }))))).toEqual(["a:Gym", "b:Call"]);
    expect(pickedLines(null)).toEqual([]);
  });
  it("a point under a line is part of it; an empty line and a copy are nothing", () => {
    expect(ids(doc(ul(li("Trip", { id: "a", sub: [li("Dates", { id: "b" })] }), li("", { id: "c" }), li("Trip", { id: "a" }))))).toEqual(["a:Trip"]);
  });
  it("knows which one the clock is on, also when the mark is on a point under it", () => {
    const d = doc(ul(li("A", { id: "a" }), li("B", { id: "b", sub: [li("C", { focused: true })] })));
    expect(pickedLines(d).map((l) => l.focused)).toEqual([false, true]);
  });
});

describe("finishing a line", () => {
  it("crosses off that line, not one that says the same, and brings it back", () => {
    const d = doc(ul(li("Gym"), li("Shop")), ul(li("Gym", { id: "a" })));
    const done = setPickedDone(d, "a", true);
    expect(state(done)).toEqual(["- Gym", "- Shop", "x Gym"]);
    expect(state(setPickedDone(done, "a", false))).toEqual(state(d));
  });
  it("checklists too, and the points under it stay as they are", () => {
    expect(state(setPickedDone(doc(ul(li("Trip", { id: "a", check: true, sub: [li("Dates")] }))), "a", true))).toEqual(["x Trip", "- Dates"]);
  });
  it("gone, or crossed off by hand: nothing else is touched", () => {
    const d = doc(ul(li("Gym", { id: "a", done: true }), li("Gym")));
    expect(setPickedDone(d, "a", true)).toBe(d);
    expect(setPickedDone(d, "nope", true)).toBe(d);
    expect(focusPicked(d, "a")).toBe(d);
  });
});

it("the focus mark: one at a time", () => {
  const d = focusPicked(doc(ul(li("A", { focused: true }), li("B", { id: "b" }))), "b");
  expect(pickedLines(d)[0].focused).toBe(true);
  expect(JSON.stringify(d).match(/"focused":true/g)).toHaveLength(1);
});

it("not a task after all", () => {
  const d = doc(ul(li("A", { id: "a" }), li("B", { id: "b" })));
  expect(ids(unpick(d, "a"))).toEqual(["b:B"]);
  expect(unpick(d, "nope")).toBe(d);
});

it("a new day: finished lines and copies are plain notes again", () => {
  const d = doc(ul(li("A", { id: "a", done: true }), li("B", { id: "b" }), li("B", { id: "b" })));
  const next = tidyPicks(d);
  expect(JSON.stringify(next).match(/"picked":"[^"]+"/g)).toEqual(['"picked":"b"']);
  expect(tidyPicks(next)).toBe(next);
});

it("lines that were worked on before this version stay tasks, nothing else becomes one", () => {
  let n = 0;
  const d = doc(ul(li("Write the offer"), li("Gym"), li("Old", { done: true }), li("Call Sam", { focused: true }), li("Write the offer")));
  const r = adoptLines(d, ["write the offer", "old"], () => `n${++n}`);
  expect(r.ids).toEqual({ "write the offer": "n1", "call sam": "n2" });
  expect(ids(r.doc)).toEqual(["n1:Write the offer", "n2:Call Sam"]);
  expect(adoptLines(d, [], () => "z").ids).toEqual({ "call sam": "z" });
});
