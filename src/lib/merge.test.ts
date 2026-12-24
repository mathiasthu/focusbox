import { describe, expect, it } from "vitest";
import { mergeHabits, mergeTasks, tasksFromOtherTab, mergeSettings, resolveNotes, sameDoc } from "./merge";
import type { SyncedTask, NotesValue, SettingsValue } from "./syncTypes";
import { deleteHabit, renameHabit, toggleDay, type Habit } from "./habits";

const t = (id: string, over: Partial<SyncedTask> = {}): SyncedTask => ({
  id,
  text: id,
  done: false,
  order: 0,
  updated_at: 1,
  ...over,
});

describe("mergeTasks (per-item LWW + tombstones)", () => {
  it("unions disjoint ids", () => {
    const out = mergeTasks([t("a")], [t("b")]);
    expect(out.map((x) => x.id).sort()).toEqual(["a", "b"]);
  });

  it("newer updated_at wins for the same id", () => {
    const out = mergeTasks(
      [t("a", { text: "old", updated_at: 1 })],
      [t("a", { text: "new", updated_at: 2 })],
    );
    expect(out).toHaveLength(1);
    expect(out[0].text).toBe("new");
  });

  it("a delete (tombstone) propagates and wins over an older edit", () => {
    const out = mergeTasks(
      [t("a", { text: "edit", updated_at: 2 })],
      [t("a", { deleted: true, updated_at: 5 })],
    );
    expect(out[0].deleted).toBe(true);
  });

  it("tombstone wins on an equal timestamp tie", () => {
    const out = mergeTasks([t("a", { updated_at: 3 })], [t("a", { deleted: true, updated_at: 3 })]);
    expect(out[0].deleted).toBe(true);
  });

  it("is commutative (same result set regardless of arg order)", () => {
    const a = [t("a", { updated_at: 2 }), t("b", { updated_at: 1 })];
    const b = [t("a", { updated_at: 5 }), t("c", { updated_at: 1 })];
    const ab = mergeTasks(a, b);
    const ba = mergeTasks(b, a);
    expect(JSON.stringify(ab)).toBe(JSON.stringify(ba));
  });

  it("sorts by order", () => {
    const out = mergeTasks([t("a", { order: 2 }), t("b", { order: 0 })], []);
    expect(out.map((x) => x.id)).toEqual(["b", "a"]);
  });
});

describe("mergeSettings (LWW)", () => {
  const s = (over: Partial<SettingsValue>): SettingsValue => ({
    theme: "system",
    accent: "clay",
    spotifyEnabled: true,
    showTasks: true,
    menubarTimer: true,
    chime: false,
    chimeSound: "bell",
    updated_at: 1,
    ...over,
  });
  it("newer wins", () => {
    expect(
      mergeSettings(s({ accent: "old", updated_at: 1 }), s({ accent: "new", updated_at: 2 })).accent,
    ).toBe("new");
  });
  it("breaks a timestamp tie the same way from both sides", () => {
    // "Ties keep local" is not commutative: two devices holding different settings at the
    // same updated_at each conclude their own copy won, each pushes it, and they ping-pong
    // with no fixed point. Ordering on content makes both pick the same side.
    const a = s({ accent: "aaa", updated_at: 5 });
    const b = s({ accent: "zzz", updated_at: 5 });
    expect(mergeSettings(a, b).accent).toBe(mergeSettings(b, a).accent);
  });

  it("is idempotent on a tie (a second merge doesn't flip back)", () => {
    const a = s({ accent: "aaa", updated_at: 5 });
    const b = s({ accent: "zzz", updated_at: 5 });
    const once = mergeSettings(a, b);
    expect(mergeSettings(once, a)).toEqual(once);
    expect(mergeSettings(once, b)).toEqual(once);
  });
});

describe("resolveNotes (LWW + conflict-copy)", () => {
  const n = (doc: unknown, updated_at: number): NotesValue => ({
    doc: doc as Record<string, unknown>,
    updated_at,
  });

  it("only local changed -> take local, no conflict", () => {
    const r = resolveNotes(n({ v: "local" }, 5), n({ v: "base" }, 1), 1);
    expect(r.current.doc).toEqual({ v: "local" });
    expect(r.conflict).toBeUndefined();
  });

  it("only remote changed -> take remote, no conflict", () => {
    const r = resolveNotes(n({ v: "base" }, 1), n({ v: "remote" }, 5), 1);
    expect(r.current.doc).toEqual({ v: "remote" });
    expect(r.conflict).toBeUndefined();
  });

  it("both diverged with different docs -> newer current + older conflict", () => {
    const r = resolveNotes(n({ v: "local" }, 7), n({ v: "remote" }, 9), 1);
    expect(r.current.doc).toEqual({ v: "remote" });
    expect(r.conflict?.doc).toEqual({ v: "local" });
  });

  it("both changed but identical docs -> no conflict", () => {
    const r = resolveNotes(n({ v: "same" }, 7), n({ v: "same" }, 9), 1);
    expect(r.conflict).toBeUndefined();
    expect(r.current.doc).toEqual({ v: "same" });
  });

  it("sameDoc ignores the order of the fields, which the desktop app's file changes", () => {
    const written = { type: "doc", content: [{ type: "text", text: "a", marks: [{ type: "bold" }] }] };
    const readBack = { content: [{ marks: [{ type: "bold" }], text: "a", type: "text" }], type: "doc" };
    expect(sameDoc(n(written, 1), n(readBack, 1))).toBe(true);
    expect(sameDoc(n(written, 1), n({ ...readBack, content: [] }, 1))).toBe(false);
    // the order of a list does matter
    expect(sameDoc(n({ content: [1, 2] }, 1), n({ content: [2, 1] }, 1))).toBe(false);
  });

  it("sameDoc deep-compares", () => {
    expect(sameDoc(n({ a: [1, 2] }, 1), n({ a: [1, 2] }, 9))).toBe(true);
    expect(sameDoc(n({ a: [1, 2] }, 1), n({ a: [1, 3] }, 9))).toBe(false);
  });

  it("a null local doc never spawns a conflict copy (fresh device adopts remote)", () => {
    // never-synced baseline + empty local + real remote: take remote, no junk conflict
    const r = resolveNotes(n(null, 0), n({ v: "remote" }, 9), null);
    expect(r.current.doc).toEqual({ v: "remote" });
    expect(r.conflict).toBeUndefined();
  });

  it("a null remote doc never spawns a conflict copy (keeps local)", () => {
    const r = resolveNotes(n({ v: "local" }, 9), n(null, 0), null);
    expect(r.current.doc).toEqual({ v: "local" });
    expect(r.conflict).toBeUndefined();
  });

  it("a wiped local cache never overwrites a real remote doc, even at an equal/synced baseline", () => {
    // Regression: local was cleared (doc null) but its updated_at still equals the
    // synced baseline + remote — must adopt remote, NOT push null over it.
    const r = resolveNotes(n(null, 100), n({ v: "remote" }, 100), 100);
    expect(r.current.doc).toEqual({ v: "remote" });
    expect(r.conflict).toBeUndefined();
  });
});

describe("mergeHabits (metadata LWW on meta_at, per-day LWW union, tombstones)", () => {
  const D1 = "2026-12-07";
  const D2 = "2026-12-08";
  const h = (id: string, over: Partial<Habit> = {}): Habit => ({
    id,
    name: id,
    order: 0,
    created_at: 1,
    updated_at: 1,
    meta_at: 1,
    days: {},
    ...over,
  });
  const json = (x: unknown) => JSON.stringify(x);

  it("is commutative and idempotent (byte-for-byte)", () => {
    const a = [
      toggleDay(h("x"), D1, 10),
      renameHabit(h("y", { order: 1 }), "Run", 12),
      h("z", { order: 2 }),
    ];
    const b = [
      toggleDay(toggleDay(h("x"), D2, 11), D1, 9),
      toggleDay(h("y", { order: 1 }), D2, 13),
      deleteHabit(h("z", { order: 2 }), 5),
      h("w", { order: 3 }),
    ];
    const ab = mergeHabits(a, b);
    expect(json(ab)).toBe(json(mergeHabits(b, a)));
    expect(json(mergeHabits(ab, ab))).toBe(json(ab));
    expect(json(mergeHabits(ab, a))).toBe(json(ab));
    expect(json(mergeHabits(ab, b))).toBe(json(ab));
  });

  it("is associative, including a tombstone between two live copies", () => {
    // old live copy with a day, a delete at t=5, a later live edit (another day) at t=6
    const a = [toggleDay(h("x"), D1, 2)];
    const b = [deleteHabit(h("x"), 5)];
    const c = [toggleDay(h("x"), D2, 6)];
    const left = mergeHabits(mergeHabits(a, b), c);
    const right = mergeHabits(a, mergeHabits(b, c));
    expect(json(left)).toBe(json(right));
    expect(left[0].deleted).toBe(true);
    expect(left[0].days).toEqual({});
  });

  it("folds many copies of one habit to the same result in every order and grouping", () => {
    const base = toggleDay(h("x", { name: "Gym" }), D1, 2);
    const copies: Habit[] = [
      base,
      renameHabit(base, "Lift", 5),
      { ...renameHabit(base, "Run", 5) }, // same meta_at as the rename above: a tie
      toggleDay(base, D2, 7),
      toggleDay(toggleDay(base, D1, 3), D2, 8),
    ];
    const withDelete = [...copies, deleteHabit(base, 6)];
    for (const set of [copies, withDelete]) {
      const perms = (xs: Habit[]): Habit[][] =>
        xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
      const results = new Set<string>();
      for (const order of perms(set)) {
        // left fold and right fold, one copy per "device"
        results.add(json(order.reduce<Habit[]>((acc, c) => mergeHabits(acc, [c]), [])));
        results.add(json(order.reduceRight<Habit[]>((acc, c) => mergeHabits([c], acc), [])));
      }
      expect(results.size).toBe(1);
    }
  });

  it("a tick on device A and a tick on another day on device B both survive", () => {
    const base = h("x");
    const out = mergeHabits([toggleDay(base, D1, 10)], [toggleDay(base, D2, 11)]);
    expect(out[0].days).toEqual({ [D1]: { done: true, at: 10 }, [D2]: { done: true, at: 11 } });
    expect(out[0].updated_at).toBe(11);
  });

  it("a later untick beats an earlier tick of the same day", () => {
    const ticked = toggleDay(h("x"), D1, 10);
    const unticked = toggleDay(ticked, D1, 20);
    expect(mergeHabits([ticked], [unticked])[0].days[D1]).toEqual({ done: false, at: 20 });
    expect(mergeHabits([unticked], [ticked])[0].days[D1]).toEqual({ done: false, at: 20 });
  });

  it("a rename on A and a tick on B both survive, whichever happened later", () => {
    const base = h("x", { name: "Gym" });
    for (const [renameAt, tickAt] of [
      [10, 20], // tick after the rename: the tick's newer updated_at must not undo the name
      [20, 10],
    ]) {
      const a = renameHabit(base, "Lift", renameAt);
      const b = toggleDay(base, D1, tickAt);
      for (const out of [mergeHabits([a], [b]), mergeHabits([b], [a])]) {
        expect(out[0].name).toBe("Lift");
        expect(out[0].days[D1]).toEqual({ done: true, at: tickAt });
        expect(out[0].updated_at).toBe(20);
      }
    }
  });

  it("a delete beats an older rename and drops the days", () => {
    const base = toggleDay(h("x"), D1, 2);
    const renamed = renameHabit(base, "Renamed", 5);
    const deleted = deleteHabit(base, 9);
    const out = mergeHabits([renamed], [deleted]);
    expect(out[0].deleted).toBe(true);
    expect(out[0].days).toEqual({});
    expect(json(out)).toBe(json(mergeHabits([deleted], [renamed])));
  });

  it("a delete is final: a later rename or tick from a device that missed it doesn't resurrect", () => {
    const base = h("x");
    const deleted = deleteHabit(base, 5);
    const later = toggleDay(renameHabit(base, "Later", 8), D1, 9);
    const out = mergeHabits([later], [deleted]);
    expect(out[0].deleted).toBe(true);
    expect(out[0].days).toEqual({});
    expect(out[0].updated_at).toBe(9);
  });

  it("breaks metadata ties deterministically, the same way on both devices", () => {
    const a = h("x", { name: "Alpha", meta_at: 7, updated_at: 7 });
    const b = h("x", { name: "Beta", meta_at: 7, updated_at: 7 });
    const ab = mergeHabits([a], [b]);
    expect(json(ab)).toBe(json(mergeHabits([b], [a])));
    // and a tombstone wins a same-stamp tie
    const del = { ...a, deleted: true };
    expect(mergeHabits([b], [del])[0].deleted).toBe(true);
    expect(mergeHabits([del], [b])[0].deleted).toBe(true);
  });

  it("breaks a same-stamp day tie deterministically (done:false wins)", () => {
    const a = h("x", { days: { [D1]: { done: true, at: 5 } } });
    const b = h("x", { days: { [D1]: { done: false, at: 5 } } });
    expect(mergeHabits([a], [b])[0].days[D1]).toEqual({ done: false, at: 5 });
    expect(mergeHabits([b], [a])[0].days[D1]).toEqual({ done: false, at: 5 });
  });

  it("outputs a canonical list: sorted by order then id, day keys sorted", () => {
    const out = mergeHabits(
      [h("b", { order: 1, days: { [D2]: { done: true, at: 3 } } }), h("c", { order: 0 })],
      [h("a", { order: 1, days: {} }), h("b", { order: 1, days: { [D1]: { done: true, at: 2 } } })],
    );
    expect(out.map((x) => x.id)).toEqual(["c", "a", "b"]);
    expect(Object.keys(out[2].days)).toEqual([D1, D2]);
  });
});

describe("tasksFromOtherTab", () => {
  const t = (id: string, at: number, over = {}) => ({ id, text: id, done: false, order: at, updated_at: at, ...over });
  it("keeps a task from each tab, newest state of both, and settles after one round", () => {
    const one = [t("before", 1, { done: true, updated_at: 9 }), t("one", 3)];
    const two = [t("before", 1), t("two", 2)];
    const both = tasksFromOtherTab(two, one);
    expect(both.map((x) => x.id)).toEqual(["before", "two", "one"]);
    expect(both[0].done).toBe(true);
    expect(tasksFromOtherTab(both, two)).toEqual(both); // so the tabs don't write back and forth
  });
  it("never brings erased data back", () => {
    expect(tasksFromOtherTab([], [t("private", 1)])).toEqual([]);
  });
});
