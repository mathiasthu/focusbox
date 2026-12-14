import { describe, expect, it } from "vitest";
import {
  confirmPick,
  dropOut,
  emptyPick,
  fromStored,
  makeCurrent,
  mergeSteps,
  pickMore,
  reconcile,
  swapRow,
  urgentCount,
  view,
} from "./todayThree";
import type { RankedTask, TodayTask } from "./todayRank";

const d = "2026-12-14";

function tt(p: Partial<TodayTask> = {}): TodayTask {
  return {
    id: "x",
    content: "Task",
    project: "Inbox",
    priority: 1,
    due: null,
    deadline: null,
    labels: [],
    minutes: null,
    parentId: null,
    ...p,
  };
}

function r(id: string): RankedTask {
  return { task: tt({ id, content: `Task ${id}` }), title: `Task ${id}`, reason: "Next in your list" };
}

const c = confirmPick({ day: d, ids: ["a", "b", "c"], pinned: [], confirmed: false });

describe("fromStored", () => {
  it("ignores a pick from another day", () => {
    expect(fromStored({ day: "2026-12-13", ids: ["a"], pinned: [], confirmed: true }, d)).toEqual(emptyPick(d));
  });
  it("ignores non-object input", () => {
    expect(fromStored("nonsense", d)).toEqual(emptyPick(d));
    expect(fromStored(null, d)).toEqual(emptyPick(d));
  });
  it("ignores a malformed shape", () => {
    expect(fromStored({ day: d, ids: ["a", 7], pinned: "x", confirmed: 1 }, d)).toEqual(emptyPick(d));
  });
  it("keeps a valid pick of today", () => {
    const raw = { day: d, ids: ["a", "b"], pinned: ["b"], confirmed: true };
    expect(fromStored(raw, d)).toEqual(raw);
  });
});

describe("reconcile, unconfirmed", () => {
  it("fills three from the ranking", () => {
    expect(reconcile(emptyPick(d), ["a", "b", "c", "d"], []).ids).toEqual(["a", "b", "c"]);
  });
  it("takes fewer when the ranking is short", () => {
    expect(reconcile(emptyPick(d), ["a", "b"], []).ids).toEqual(["a", "b"]);
  });
  it("uses skipped ids only after the others", () => {
    expect(reconcile(emptyPick(d), ["a", "b", "c", "d"], ["a"]).ids).toEqual(["b", "c", "d"]);
    expect(reconcile(emptyPick(d), ["a", "b"], ["a"]).ids).toEqual(["b", "a"]);
  });
  it("keeps a pinned row in its row when the ranking changes", () => {
    const p = swapRow(reconcile(emptyPick(d), ["a", "b", "c", "d"], []), 1, "d");
    expect(reconcile(p, ["c", "a", "b", "d"], []).ids).toEqual(["c", "d", "a"]);
  });
  it("drops a pinned id that left the ranking", () => {
    const p = swapRow(reconcile(emptyPick(d), ["a", "b", "c", "d"], []), 1, "d");
    const out = reconcile(p, ["a", "b", "c"], []);
    expect(out.ids).toEqual(["a", "b", "c"]);
    expect(out.pinned).toEqual([]);
  });
  it("does not mutate its input", () => {
    const p = emptyPick(d);
    reconcile(p, ["a"], []);
    expect(p).toEqual(emptyPick(d));
  });
});

describe("swapRow", () => {
  it("exchanges rows when the id is already in another row", () => {
    expect(swapRow({ day: d, ids: ["a", "b", "c"], pinned: [], confirmed: false }, 0, "c").ids).toEqual(["c", "b", "a"]);
  });
  it("replaces a row and pins the new id", () => {
    const out = swapRow({ day: d, ids: ["a", "b", "c"], pinned: ["b"], confirmed: false }, 1, "z");
    expect(out.ids).toEqual(["a", "z", "c"]);
    expect(out.pinned).toEqual(["z"]);
  });
});

describe("reconcile, confirmed", () => {
  it("never tops up and keeps order", () => {
    expect(reconcile(c, ["c", "x", "a"], []).ids).toEqual(["a", "c"]);
  });
  it("keeps the three and their order when the ranking reorders", () => {
    expect(reconcile(c, ["z", "c", "b", "a"], []).ids).toEqual(["a", "b", "c"]);
  });
});

describe("makeCurrent", () => {
  it("swaps an id already picked with position 0", () => {
    expect(makeCurrent(c, "c").ids).toEqual(["c", "b", "a"]);
  });
  it("inserts a new id at 0 and drops the last when over three", () => {
    expect(makeCurrent(c, "x").ids).toEqual(["x", "a", "b"]);
  });
  it("inserts without dropping when under three", () => {
    expect(makeCurrent({ ...c, ids: ["a"] }, "x").ids).toEqual(["x", "a"]);
  });
});

describe("dropOut and pickMore", () => {
  it("dropOut does not refill", () => {
    expect(dropOut(c, "a").ids).toEqual(["b", "c"]);
  });
  it("pickMore starts a fresh pick", () => {
    expect(pickMore(d)).toEqual(emptyPick(d));
  });
});

describe("view", () => {
  const ranked = ["a", "b", "c", "d", "e"].map(r);
  it("is empty with no ranking", () => {
    expect(view(emptyPick(d), [], []).state).toBe("empty");
  });
  it("is empty while the ranking is still loading, even with a confirmed pick", () => {
    expect(view(c, null, []).state).toBe("empty");
    expect(view(emptyPick(d), null, []).state).toBe("empty");
  });
  it("is finished when the last picked task closed and nothing else is due", () => {
    const fin = view({ ...c, ids: [] }, [], []);
    expect([fin.state, fin.three, fin.current, fin.rest]).toEqual(["finished", [], null, []]);
    expect(view(c, [], []).state).toBe("finished");
  });
  it("shows a proposal", () => {
    const prop = view(reconcile(emptyPick(d), ["a", "b", "c", "d", "e"], []), ranked, []);
    expect([prop.state, prop.current?.task.id, prop.rest.map((x) => x.task.id)]).toEqual(["proposal", "a", ["d", "e"]]);
  });
  it("shows the active pick", () => {
    const act = view(c, ranked, []);
    expect([act.state, act.current?.task.id, act.position, act.total]).toEqual(["active", "a", 1, 3]);
  });
  it("hides a pending Done without changing the pick", () => {
    const hid = view(c, ranked, ["a"]);
    expect([hid.current?.task.id, hid.total]).toEqual(["b", 2]);
    expect(hid.rest.map((x) => x.task.id)).toEqual(["d", "e"]);
    expect(view(c, ranked, []).current?.task.id).toBe("a");
  });
  it("is finished when a confirmed pick has no visible id", () => {
    const fin = view({ ...c, ids: [] }, ranked, []);
    expect([fin.state, fin.current, fin.rest.length]).toEqual(["finished", null, 5]);
    expect(view(c, ranked, ["a", "b", "c"]).state).toBe("finished");
  });
});

describe("urgentCount", () => {
  it("counts a task whose deadline is today", () => {
    const rest = [{ ...r("a"), task: tt({ id: "a", deadline: d }) }];
    expect(urgentCount(rest, rest.map((x) => x.task), d)).toBe(1);
  });
  it("does not count a P1 without a deadline", () => {
    const rest = [{ ...r("a"), task: tt({ id: "a", priority: 4 }) }];
    expect(urgentCount(rest, rest.map((x) => x.task), d)).toBe(0);
  });
});

describe("mergeSteps", () => {
  it("keeps a step when a later ranking has none for that id", () => {
    const prev = { a: "open the deck" };
    const out = mergeSteps(prev, [r("a"), { ...r("b"), firstStep: "call Sam" }]);
    expect(out).toEqual({ a: "open the deck", b: "call Sam" });
    expect(prev).toEqual({ a: "open the deck" });
  });
});
