import { describe, expect, it } from "vitest";
import { addMove, bringBack, cancelled, emptyDay, forget, logDid, moveLines, nextMove, oldLines, placeFor, placeOf, readDay, rewrite, setPlace, settle, takeMoves } from "./dotDay";

const day = "2026-12-22";
const now = 1_800_000_000_000;
const place = (steps: string[], over = {}) => ({ ...placeOf(emptyDay(day), "a", steps), ...over });

describe("reading what was stored", () => {
  it("survives rubbish", () => {
    for (const raw of [null, 5, "x", [], { day, places: { a: 3 }, did: [1, { key: "k" }], order: [1, "b"], typed: "no" }]) {
      const d = readDay(raw, day, now);
      expect(d.day).toBe(day);
      expect(d.did).toEqual([]);
    }
  });
  it("a new day starts empty but keeps the places", () => {
    let d = setPlace(emptyDay("2026-12-21"), "a", place(["one", "two"], { step: 1 }), now - 1000);
    d = logDid({ ...d, order: ["a"] }, { key: "b", title: "B", at: now, minutes: 3, half: false });
    const next = readDay(JSON.parse(JSON.stringify(d)), day, now);
    expect(next.order).toEqual([]);
    expect(next.did).toEqual([]);
    expect(next.places.a.step).toBe(1);
  });
  it("drops places nobody touched for two weeks", () => {
    const d = setPlace(emptyDay(day), "a", place(["one"]), now - 15 * 86_400_000);
    expect(readDay(d, day, now).places).toEqual({});
  });
});

describe("moving on", () => {
  it("did it: next, then keep going", () => {
    const one = nextMove(place(["a", "b"]));
    expect(one.step).toBe(1);
    const two = nextMove(one);
    expect(two).toMatchObject({ step: 1, open: true });
    expect(addMove(two, " c ")).toMatchObject({ steps: ["a", "b", "c"], step: 2, open: false });
  });
  it("the pencil", () => {
    expect(rewrite(place(["a", "b"], { step: 1 }), "  new\nwords ").steps).toEqual(["a", "new words"]);
    expect(rewrite(place([]), "first").steps).toEqual(["first"]);
    for (let n = 117; n < 122; n++) {
      const text = `${"x".repeat(n)}😀 more`;
      expect(JSON.stringify([rewrite(place(["a"]), text), addMove(place(["a"]), text)])).not.toMatch(/\\ud[89a-f]/i);
    }
    expect(rewrite(place(["a"]), "   ").steps).toEqual(["a"]);
  });
  it("Claude's moves never replace what is on screen", () => {
    expect(takeMoves(place([]), ["x", "y"])).toMatchObject({ steps: ["x", "y"], step: 0, asked: true });
    expect(takeMoves(place(["Open it"]), ["open it", "y"]).steps).toEqual(["Open it", "y"]);
    expect(takeMoves(place(["Open it"], { open: true }), ["Open it", "y", "z"])).toMatchObject({ step: 1, open: false, steps: ["Open it", "y", "z"] });
    expect(takeMoves(place(["a"], { open: true }), [])).toMatchObject({ open: true, asked: true });
  });
});

describe("where a task was left", () => {
  const task = (steps: string[]) => ({ key: "a", steps, firstStep: "" });
  it("subtasks in Todoist are read fresh: a new one is never skipped", () => {
    const d = setPlace(emptyDay(day), "a", place(["Find it", "Send it"], { step: 1 }), now);
    const p = placeFor(d, task(["Send it", "Pay the tax"]));
    expect(p).toMatchObject({ steps: ["Find it", "Send it", "Pay the tax"], step: 1, open: false });
  });
  it("one that was ticked elsewhere is gone, all ticked means keep going", () => {
    const d = setPlace(emptyDay(day), "a", place(["Find it", "Send it"], { step: 1 }), now);
    expect(placeFor(d, task(["Pay the tax"])).steps).toEqual(["Find it", "Pay the tax"]);
    const all = setPlace(emptyDay(day), "a", place(["Find it"], { open: true }), now);
    expect(placeFor(all, task(["Find it"]))).toMatchObject({ steps: ["Find it"], open: true });
  });
  it("a move typed here stays with them", () => {
    const d = setPlace(emptyDay(day), "a", addMove(place(["Find it"], { open: true }), "Print it"), now);
    expect(placeFor(d, task(["Find it"]))).toMatchObject({ steps: ["Find it", "Print it"], step: 1, open: false });
  });
  it("without a place it starts at the first", () => {
    expect(placeFor(emptyDay(day), task(["x", "y"]))).toMatchObject({ steps: ["x", "y"], step: 0, open: false });
    expect(placeFor(emptyDay(day), { key: "a", steps: [], firstStep: "Open it" }).steps).toEqual(["Open it"]);
  });
  it("done before there was a move: the title counts as the first", () => {
    expect(nextMove(place([]), "Call Sam")).toMatchObject({ steps: ["Call Sam"], open: true });
  });
});

describe("Undo", () => {
  it("gives back the time, the place and the earlier dot", () => {
    const earlier = { key: "l:offer", title: "Offer", at: 1, minutes: 30, half: true };
    let d = logDid(emptyDay(day), earlier);
    d = logDid({ ...forget(d, "l:offer"), asleep: ["9"] }, { ...earlier, at: 2, minutes: 38, half: false });
    const back = bringBack(d, { key: "l:offer", title: "Offer", place: place(["x"], { spentMs: 38 * 60_000 }), earlier, todoistId: "9" }, ["b", "l:offer"], now);
    expect(back).toMatchObject({ did: [earlier], asleep: [], order: ["l:offer", "b"] });
    expect(back.places["l:offer"].spentMs).toBe(38 * 60_000);
  });
});

describe("the clock stops without a word", () => {
  const then = new Date(2026, 11, 22, 15).getTime();
  const live = { key: "l:a", title: "Offer", spentMs: 110 * 60_000, at: then };
  it("a restart in the middle of a block keeps the time and the place", () => {
    const stored = JSON.parse(JSON.stringify({ ...setPlace(emptyDay(day), "l:a", place(["one", "two"], { step: 1 }), now), live }));
    const d = settle(readDay(stored, day, now));
    expect(d.live).toBeUndefined();
    expect(d.places["l:a"]).toMatchObject({ steps: ["one", "two"], step: 1, spentMs: 110 * 60_000 });
    expect(d.did).toEqual([{ key: "l:a", title: "Offer", at: then, minutes: 110, half: true }]);
    expect(settle(d)).toBe(d);
    const next = settle(readDay(stored, "2026-12-23", now));
    expect(next.did).toEqual([]);
    expect(next.places["l:a"].spentMs).toBe(110 * 60_000);
  });
  it("cancelled: no time, no dot, and what was there before stays", () => {
    const before = logDid(setPlace(emptyDay(day), "a", place(["one", "two"], { step: 1, spentMs: 120_000 }), now), { key: "a", title: "A", at: now, minutes: 2, half: true });
    expect(settle(cancelled({ ...before, live: { key: "a", title: "A", spentMs: 160_000, at: now } }))).toEqual(before);
  });
  it("rubbish is not a running task", () => {
    expect(readDay({ day, live: { key: 3 } }, day, now).live).toBeUndefined();
  });
});

it("notes lines from before v0.2.64 keep their time under their new id", () => {
  let d = { ...setPlace(emptyDay(day), "l:offer", place(["x"], { spentMs: 5 }), now), kept: ["offer", "only seen"], order: ["t:1", "l:offer"] };
  d = logDid(d, { key: "l:offer", title: "Offer", at: 1, minutes: 5, half: true });
  expect(oldLines(d)).toEqual(["offer"]);
  const next = moveLines(d, { offer: "n1" });
  expect(next).toMatchObject({ kept: [], order: ["t:1", "l:n1"], did: [{ key: "l:n1" }] });
  expect(next.places["l:n1"].spentMs).toBe(5);
});

describe("the day", () => {
  it("one dot per task", () => {
    let d = logDid(emptyDay(day), { key: "a", title: "A", at: 1, minutes: 3, half: true });
    d = logDid(d, { key: "a", title: "A", at: 2, minutes: 9, half: false });
    expect(d.did).toEqual([{ key: "a", title: "A", at: 2, minutes: 9, half: false }]);
  });
  it("a finished task is forgotten", () => {
    const d = forget({ ...setPlace(emptyDay(day), "x:tidy up", place([]), now), typed: ["Tidy up", "Other"], order: ["x:tidy up", "b"] }, "x:tidy up");
    expect(d).toMatchObject({ places: {}, typed: ["Other"], order: ["b"] });
  });
});
