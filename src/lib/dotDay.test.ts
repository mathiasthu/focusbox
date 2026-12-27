import { describe, expect, it } from "vitest";
import { bringBack, cancelled, emptyDay, forget, logDid, moveLines, oldLines, placeOf, readDay, setPlace, settle } from "./dotDay";

const day = "2026-12-22";
const now = 1_800_000_000_000;
const place = (spentMs = 0) => ({ ...placeOf(emptyDay(day), "a"), spentMs });

describe("reading what was stored", () => {
  it("survives rubbish", () => {
    for (const raw of [null, 5, "x", [], { day, places: { a: 3 }, did: [1, { key: "k" }], order: [1, "b"], typed: "no" }]) {
      const d = readDay(raw, day, now);
      expect(d.day).toBe(day);
      expect(d.did).toEqual([]);
    }
  });
  it("a new day starts empty but keeps the places", () => {
    let d = setPlace(emptyDay("2026-12-21"), "a", place(60_000), now - 1000);
    d = logDid({ ...d, order: ["a"] }, { key: "b", title: "B", at: now, minutes: 3, half: false });
    const next = readDay(JSON.parse(JSON.stringify(d)), day, now);
    expect(next.order).toEqual([]);
    expect(next.did).toEqual([]);
    expect(next.places.a.spentMs).toBe(60_000);
  });
  it("drops places nobody touched for two weeks", () => {
    const d = setPlace(emptyDay(day), "a", place(), now - 15 * 86_400_000);
    expect(readDay(d, day, now).places).toEqual({});
  });
});

describe("a day saved by an older version, with small steps in it", () => {
  const old = { steps: ["Open the website", "Log in"], step: 1, open: true, spentMs: 600_000, asked: true, mine: ["Log in"], at: now - 1000 };
  it("keeps the time and leaves the steps behind", () => {
    const d = readDay({ day, order: ["l:1"], places: { "l:1": old } }, day, now);
    expect(d.places["l:1"]).toEqual({ spentMs: 600_000, at: now - 1000 });
    expect(d.order).toEqual(["l:1"]);
  });
});

describe("Undo", () => {
  it("gives back the time, the place and the earlier dot", () => {
    const earlier = { key: "l:offer", title: "Offer", at: 1, minutes: 30, half: true };
    let d = logDid(emptyDay(day), earlier);
    d = logDid({ ...forget(d, "l:offer"), asleep: ["9"] }, { ...earlier, at: 2, minutes: 38, half: false });
    const back = bringBack(d, { key: "l:offer", title: "Offer", place: place(38 * 60_000), earlier, todoistId: "9" }, ["b", "l:offer"], now);
    expect(back).toMatchObject({ did: [earlier], asleep: [], order: ["l:offer", "b"] });
    expect(back.places["l:offer"].spentMs).toBe(38 * 60_000);
  });
});

describe("the clock stops without a word", () => {
  const then = new Date(2026, 11, 22, 15).getTime();
  const live = { key: "l:a", title: "Offer", spentMs: 110 * 60_000, at: then };
  it("a restart in the middle of a block keeps the time", () => {
    const stored = JSON.parse(JSON.stringify({ ...setPlace(emptyDay(day), "l:a", place(), now), live }));
    const d = settle(readDay(stored, day, now));
    expect(d.live).toBeUndefined();
    expect(d.places["l:a"]).toMatchObject({ spentMs: 110 * 60_000 });
    expect(d.did).toEqual([{ key: "l:a", title: "Offer", at: then, minutes: 110, half: true }]);
    expect(settle(d)).toBe(d);
    const next = settle(readDay(stored, "2026-12-23", now));
    expect(next.did).toEqual([]);
    expect(next.places["l:a"].spentMs).toBe(110 * 60_000);
  });
  it("cancelled: no time, no dot, and what was there before stays", () => {
    const before = logDid(setPlace(emptyDay(day), "a", place(120_000), now), { key: "a", title: "A", at: now, minutes: 2, half: true });
    expect(settle(cancelled({ ...before, live: { key: "a", title: "A", spentMs: 160_000, at: now } }))).toEqual(before);
  });
  it("rubbish is not a running task", () => {
    expect(readDay({ day, live: { key: 3 } }, day, now).live).toBeUndefined();
  });
});

it("notes lines from before v0.2.64 keep their time under their new id", () => {
  let d = { ...setPlace(emptyDay(day), "l:offer", place(5), now), kept: ["offer", "only seen"], order: ["t:1", "l:offer"] };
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
    const d = forget({ ...setPlace(emptyDay(day), "x:tidy up", place(), now), typed: ["Tidy up", "Other"], order: ["x:tidy up", "b"] }, "x:tidy up");
    expect(d).toMatchObject({ places: {}, typed: ["Other"], order: ["b"] });
  });
});
