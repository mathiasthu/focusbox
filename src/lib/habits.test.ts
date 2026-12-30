import { describe, expect, it } from "vitest";
import {
  addDays,
  bestStreak,
  dayKey,
  dayLabel,
  deleteHabit,
  historyGrid,
  isDone,
  lastSevenDays,
  liveHabits,
  newHabit,
  normalizeHabits,
  renameHabit,
  sortHabits,
  streak,
  todayProgress,
  toggleDay,
  toggleDisplayedDay,
  weekRate,
  type Habit,
} from "./habits";

// Every timestamp below is built from LOCAL parts (new Date(y, m, d, h)), never from an
// ISO string or Date.UTC, so the suite means the same thing in any timezone.
const local = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

const TODAY = "2026-12-08"; // a Tuesday
const NOW = local(2026, 12, 8, 9);

/** A habit created long before TODAY, done on exactly the given day keys. */
const habit = (id: string, doneKeys: string[] = [], over: Partial<Habit> = {}): Habit => ({
  id,
  name: id,
  order: 0,
  created_at: local(2026, 1, 1),
  updated_at: 1,
  meta_at: local(2026, 1, 1),
  days: Object.fromEntries(doneKeys.map((k) => [k, { done: true, at: 1 }])),
  ...over,
});

const ago = (n: number) => addDays(TODAY, -n);

describe("dayKey", () => {
  it("uses the local calendar day, even at 03:00 (before 07:00 at GMT+7)", () => {
    expect(dayKey(new Date(2026, 11, 8, 3, 0))).toBe("2026-12-08");
    expect(dayKey(new Date(2026, 0, 5, 0, 0, 1))).toBe("2026-01-05");
    expect(dayKey(new Date(2026, 0, 5, 23, 59, 59))).toBe("2026-01-05");
  });

  it("zero-pads month and day", () => {
    expect(dayKey(new Date(2026, 2, 4, 12))).toBe("2026-03-04");
  });
});

describe("addDays", () => {
  it("crosses a month end, a year end and a leap day", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
  });

  it("steps over DST changes without skipping or repeating a day", () => {
    const sunday = dayKey(new Date(2026, 2, 29)); // EU spring-forward day
    expect(sunday).toBe("2026-03-29");
    expect(addDays(sunday, 1)).toBe("2026-03-30");
    expect(addDays(sunday, -1)).toBe("2026-03-28");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09"); // US spring-forward
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02"); // US fall-back
    expect(addDays("2026-10-25", 1)).toBe("2026-10-26"); // EU fall-back
  });

  it("walks a whole year one day at a time, 365 distinct days", () => {
    const seen = new Set<string>();
    let k = "2026-01-01";
    for (let i = 0; i < 365; i++) {
      seen.add(k);
      k = addDays(k, 1);
    }
    expect(k).toBe("2027-01-01");
    expect(seen.size).toBe(365);
  });

  it("n = 0 is the same day", () => {
    expect(addDays(TODAY, 0)).toBe(TODAY);
  });
});

describe("correcting a displayed habit day", () => {
  const yesterday = ago(1);
  const displayed = habit("walk");

  it("edits just the selected day on top of a newer list, even across a clock change", () => {
    const fresh = toggleDay({ ...displayed, name: "Walk outside" }, TODAY, NOW + 500);
    const other = habit("read");
    const list = [other, fresh];
    const changed = toggleDisplayedDay(list, displayed, yesterday, NOW);
    expect(changed[0]).toBe(other);
    expect(changed[1].name).toBe("Walk outside");
    expect(isDone(changed[1], yesterday)).toBe(true);
    expect(isDone(changed[1], TODAY)).toBe(true);
    expect(isDone(fresh, yesterday)).toBe(false);
    const undo = toggleDisplayedDay(changed, changed[1], yesterday, NOW - 1);
    expect(undo[1].days[yesterday]).toEqual({ done: false, at: NOW + 1 });
    expect(isDone(undo[1], TODAY)).toBe(true);
  });

  it("never undoes the same change received from another device or revives a deletion", () => {
    for (const list of [[], [deleteHabit(displayed, NOW)], [toggleDay(displayed, yesterday, NOW)]]) {
      expect(toggleDisplayedDay(list, displayed, yesterday, NOW + 1)).toBe(list);
    }
  });

  it("rejects a future day and respects what the phone showed over midnight", () => {
    const list = [displayed];
    expect(toggleDisplayedDay(list, displayed, addDays(TODAY, 1), NOW)).toBe(list);
    const oldScreen = toggleDay(displayed, yesterday, NOW - 1);
    expect(toggleDisplayedDay(list, oldScreen, TODAY, NOW, yesterday)).toBe(list);
  });
});

describe("toggleDay / isDone", () => {
  it("ticks, stamps the day and the habit, and does not mutate the input", () => {
    const h = habit("a");
    const out = toggleDay(h, TODAY, NOW);
    expect(isDone(out, TODAY)).toBe(true);
    expect(out.days[TODAY]).toEqual({ done: true, at: NOW });
    expect(out.updated_at).toBe(NOW);
    expect(out).not.toBe(h);
    expect(h.days).toEqual({});
  });

  it("an untick keeps the entry as done:false with a newer stamp", () => {
    const ticked = toggleDay(habit("a"), TODAY, NOW);
    const unticked = toggleDay(ticked, TODAY, NOW + 5);
    expect(isDone(unticked, TODAY)).toBe(false);
    expect(unticked.days[TODAY]).toEqual({ done: false, at: NOW + 5 });
    expect(Object.keys(unticked.days)).toEqual([TODAY]);
  });

  it("unticks a day received from a device with a faster clock", () => {
    const ticked = toggleDay(habit("a"), TODAY, NOW + 5000);
    const unticked = toggleDay(ticked, TODAY, NOW);
    expect(unticked.days[TODAY].done).toBe(false);
    expect(unticked.days[TODAY].at).toBeGreaterThan(ticked.days[TODAY].at);
    expect(unticked.updated_at).toBe(unticked.days[TODAY].at);
  });

  it("keeps day keys sorted however they are written", () => {
    let h = habit("a");
    h = toggleDay(h, "2026-12-08", 1);
    h = toggleDay(h, "2026-12-01", 2);
    h = toggleDay(h, "2026-12-05", 3);
    expect(Object.keys(h.days)).toEqual(["2026-12-01", "2026-12-05", "2026-12-08"]);
  });

  it("isDone is false for a day with no entry", () => {
    expect(isDone(habit("a"), TODAY)).toBe(false);
  });
});

describe("streak", () => {
  it("counts back from today when today is done", () => {
    expect(streak(habit("a", [TODAY, ago(1), ago(2)]), TODAY)).toBe(3);
    expect(streak(habit("a", [TODAY]), TODAY)).toBe(1);
  });

  it("counts back from yesterday when only today is still open", () => {
    expect(streak(habit("a", [ago(1)]), TODAY)).toBe(1);
    expect(streak(habit("a", [ago(1), ago(2), ago(3)]), TODAY)).toBe(3);
  });

  it("stops at a gap", () => {
    expect(streak(habit("a", [TODAY, ago(1), ago(3), ago(4)]), TODAY)).toBe(2);
  });

  it("is 0 when neither today nor yesterday is done", () => {
    expect(streak(habit("a"), TODAY)).toBe(0);
    expect(streak(habit("a", [ago(2), ago(3)]), TODAY)).toBe(0);
  });

  it("an untick (done:false) breaks the streak at that day", () => {
    const h = habit("a", [TODAY, ago(1), ago(2)]);
    expect(streak(h, TODAY)).toBe(3);
    const broken = toggleDay(h, ago(1), NOW);
    expect(broken.days[ago(1)]).toEqual({ done: false, at: NOW });
    expect(streak(broken, TODAY)).toBe(1);
  });

  it("unticking the only done day, today, leaves 0", () => {
    const h = toggleDay(habit("a", [TODAY]), TODAY, NOW);
    expect(streak(h, TODAY)).toBe(0);
  });

  it("runs across a month and year boundary", () => {
    const h = habit("a", ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
    expect(streak(h, "2027-01-02")).toBe(4);
  });
});

describe("todayProgress", () => {
  it("counts habits done today out of all habits", () => {
    const hs = [habit("a", [TODAY]), habit("b", [ago(1)]), habit("c", [TODAY, ago(1)])];
    expect(todayProgress(hs, TODAY)).toEqual({ done: 2, total: 3 });
  });

  it("an unticked day counts as not done; no habits is 0 of 0", () => {
    expect(todayProgress([toggleDay(habit("a", [TODAY]), TODAY, NOW)], TODAY)).toEqual({
      done: 0,
      total: 1,
    });
    expect(todayProgress([], TODAY)).toEqual({ done: 0, total: 0 });
  });
});

describe("lastSevenDays", () => {
  it("runs oldest to today with weekday initials", () => {
    const days = lastSevenDays(TODAY);
    expect(days.map((d) => d.key)).toEqual([
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
      "2026-12-07",
      "2026-12-08",
    ]);
    // Wed Thu Fri Sat Sun Mon Tue
    expect(days.map((d) => d.initial).join("")).toBe("WTFSSMT");
  });

  it("crosses a month boundary", () => {
    const days = lastSevenDays("2027-01-03");
    expect(days[0].key).toBe("2026-12-28");
    expect(days[6].key).toBe("2027-01-03");
  });
});

describe("weekRate", () => {
  it("is done ticks over habits x 7 days for habits that existed all week", () => {
    const a = habit("a", [TODAY, ago(1), ago(2), ago(3)]); // 4
    const b = habit("b", [TODAY, ago(5), ago(6)]); // 3
    expect(weekRate([a, b], TODAY)).toBeCloseTo(7 / 14);
  });

  it("only counts days from the one a habit was created (mid-week habit)", () => {
    // created Sun 6 Dec: eligible Sun, Mon, Tue = 3 days; ticked Mon and Tue
    const fresh = habit("fresh", [ago(1), TODAY], { created_at: local(2026, 12, 6, 15) });
    expect(weekRate([fresh], TODAY)).toBeCloseTo(2 / 3);
    // next to a habit that has existed all week and was never ticked: 2 / (3 + 7)
    expect(weekRate([fresh, habit("old")], TODAY)).toBeCloseTo(2 / 10);
  });

  it("a habit created today has one eligible day", () => {
    const h = habit("a", [], { created_at: local(2026, 12, 8, 8) });
    expect(weekRate([h], TODAY)).toBe(0);
    expect(weekRate([toggleDay(h, TODAY, NOW)], TODAY)).toBe(1);
  });

  it("ignores ticks from before the habit existed, so it never passes 100%", () => {
    const h = habit("a", [ago(3), TODAY], { created_at: local(2026, 12, 8, 8) });
    expect(weekRate([h], TODAY)).toBe(1);
  });

  it("ignores ticks older than 7 days", () => {
    expect(weekRate([habit("a", [ago(7), ago(8)])], TODAY)).toBe(0);
  });

  it("is null when there is nothing to divide by", () => {
    expect(weekRate([], TODAY)).toBeNull();
    const future = habit("a", [], { created_at: local(2026, 12, 20) });
    expect(weekRate([future], TODAY)).toBeNull();
  });
});

describe("dayLabel", () => {
  it("is the uppercase weekday, day and month with no comma", () => {
    expect(dayLabel("2026-12-08")).toBe("TUE 8 DEC");
    expect(dayLabel("2027-01-03")).toBe("SUN 3 JAN");
  });
});

describe("newHabit / renameHabit / sortHabits", () => {
  it("newHabit trims the name, starts with no days and gets a fresh id", () => {
    const a = newHabit("  Gym  ", 2, NOW);
    const b = newHabit("Gym", 3, NOW);
    expect(a).toMatchObject({ name: "Gym", order: 2, created_at: NOW, updated_at: NOW, days: {} });
    expect(a.id).toBeTruthy();
    expect(a.id).not.toBe(b.id);
  });

  it("renameHabit trims and stamps; empty or unchanged names return the same object", () => {
    const h = habit("a", [], { name: "Gym" });
    const out = renameHabit(h, "  Run  ", NOW);
    expect(out).toMatchObject({ name: "Run", updated_at: NOW });
    expect(renameHabit(h, "   ", NOW)).toBe(h);
    expect(renameHabit(h, "Gym", NOW)).toBe(h);
    expect(h.name).toBe("Gym");
  });

  it("sortHabits orders by order then id, without mutating", () => {
    const input = [
      habit("b", [], { order: 1 }),
      habit("a", [], { order: 1 }),
      habit("c", [], { order: 0 }),
    ];
    expect(sortHabits(input).map((h) => h.id)).toEqual(["c", "a", "b"]);
    expect(input.map((h) => h.id)).toEqual(["b", "a", "c"]);
  });
});

describe("normalizeHabits", () => {
  it("returns [] for anything that is not an array", () => {
    for (const raw of [null, undefined, "x", 5, true, {}, { habits: [] }]) {
      expect(normalizeHabits(raw, NOW)).toEqual([]);
    }
  });

  it("drops malformed entries and keeps the good one", () => {
    const out = normalizeHabits(
      [
        null,
        5,
        "x",
        [],
        { id: 1, name: "numeric id" },
        { id: "", name: "empty id" },
        { id: "noname" },
        { id: "blank", name: "   " },
        { id: "ok", name: "Gym" },
      ],
      NOW,
    );
    expect(out.map((h) => h.id)).toEqual(["ok"]);
  });

  it("coerces bad fields and cleans the days", () => {
    const [h] = normalizeHabits(
      [
        {
          id: "a",
          name: " Gym ",
          order: "3", // wrong type -> falls back to its position
          created_at: Number.NaN,
          updated_at: undefined,
          days: {
            "2026-12-08": { done: "yes", at: 5 }, // not literally true -> false
            "2026-12-07": { done: true, at: 9 },
            "2026-12-06": 5, // not an object
            "2026-12-05": { done: true }, // no stamp -> 0
            "2026-02-31": { done: true, at: 1 }, // not a real day
            "12/04/2026": { done: true, at: 1 }, // not a day key
            ["__proto__"]: { done: true, at: 1 }, // an own key by that name
          },
        },
      ],
      NOW,
    );
    expect(h.name).toBe("Gym");
    expect(h.order).toBe(0);
    expect(h.created_at).toBe(NOW);
    expect(h.updated_at).toBe(NOW);
    expect(Object.keys(h.days)).toEqual(["2026-12-05", "2026-12-07", "2026-12-08"]);
    expect(h.days["2026-12-05"]).toEqual({ done: true, at: 0 });
    expect(h.days["2026-12-07"]).toEqual({ done: true, at: 9 });
    expect(h.days["2026-12-08"]).toEqual({ done: false, at: 5 });
  });

  it("days that is not an object becomes empty", () => {
    for (const days of [null, "x", 3, [], undefined]) {
      const [h] = normalizeHabits([{ id: "a", name: "A", days }], NOW);
      expect(h.days).toEqual({});
    }
  });

  it("sorts by order then id", () => {
    const out = normalizeHabits(
      [
        { id: "b", name: "B", order: 1 },
        { id: "a", name: "A", order: 1 },
        { id: "c", name: "C", order: 0 },
      ],
      NOW,
    );
    expect(out.map((h) => h.id)).toEqual(["c", "a", "b"]);
  });

  it("a repeated id keeps the most recently updated copy", () => {
    const out = normalizeHabits(
      [
        { id: "d", name: "old", updated_at: 1 },
        { id: "d", name: "new", updated_at: 5 },
        { id: "d", name: "older", updated_at: 3 },
      ],
      NOW,
    );
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe("new");
  });

  it("round-trips well-formed data through JSON unchanged", () => {
    const hs = [
      toggleDay(toggleDay(habit("a", [], { order: 0 }), ago(1), 10), TODAY, 20),
      habit("b", [ago(2)], { order: 1 }),
    ];
    expect(normalizeHabits(JSON.parse(JSON.stringify(hs)), NOW)).toEqual(hs);
  });
});

describe("tombstones and the metadata stamp", () => {
  it("deleteHabit keeps a tombstone with no days, stamped now", () => {
    const h = habit("a", [TODAY, ago(1)]);
    const out = deleteHabit(h, NOW);
    expect(out).toMatchObject({ id: "a", deleted: true, updated_at: NOW, meta_at: NOW, days: {} });
    expect(h.deleted).toBeUndefined(); // input untouched
  });

  it("rename moves meta_at; a tick moves only updated_at and the day's stamp", () => {
    const h = habit("a", [], { name: "Gym" });
    expect(renameHabit(h, "Run", NOW)).toMatchObject({ updated_at: NOW, meta_at: NOW });
    const ticked = toggleDay(h, TODAY, NOW);
    expect(ticked.updated_at).toBe(NOW);
    expect(ticked.meta_at).toBe(h.meta_at);
    expect(newHabit("x", 0, NOW).meta_at).toBe(NOW);
  });

  it("liveHabits, todayProgress and weekRate ignore tombstones", () => {
    const live = habit("a", [TODAY]);
    const gone = deleteHabit(habit("b", [TODAY]), NOW);
    expect(liveHabits([live, gone]).map((h) => h.id)).toEqual(["a"]);
    expect(todayProgress([live, gone], TODAY)).toEqual({ done: 1, total: 1 });
    expect(todayProgress([gone], TODAY)).toEqual({ done: 0, total: 0 });
    expect(weekRate([gone], TODAY)).toBeNull();
    expect(weekRate([live, gone], TODAY)).toBeCloseTo(1 / 7);
  });

  it("normalizeHabits keeps tombstones (without days) and defaults meta_at to created_at", () => {
    const out = normalizeHabits(
      [
        { id: "gone", name: "Gone", order: 0, deleted: true, days: { [TODAY]: { done: true, at: 1 } } },
        { id: "old", name: "Old", order: 1, created_at: 7, updated_at: 9 },
      ],
      NOW,
    );
    expect(out[0]).toMatchObject({ id: "gone", deleted: true, days: {} });
    expect(out[1].meta_at).toBe(7);
    expect(out[1].deleted).toBeUndefined();
    expect(Object.keys(out[1])).not.toContain("deleted"); // canonical: absent, not false
  });

  it("normalizeHabits applies the stamp function to every timestamp", () => {
    const [h] = normalizeHabits(
      [{ id: "a", name: "A", created_at: 50, updated_at: 60, meta_at: 55, days: { [TODAY]: { done: true, at: 70 } } }],
      NOW,
      (t) => Math.min(t, 52),
    );
    expect(h).toMatchObject({ created_at: 50, updated_at: 52, meta_at: 52 });
    expect(h.days[TODAY].at).toBe(52);
  });
});

describe("bestStreak", () => {
  it("is 0 with no done days", () => {
    expect(bestStreak(habit("a"))).toBe(0);
  });

  it("finds the longest run when there are gaps", () => {
    const h = habit("a", [
      "2026-11-01",
      "2026-11-02", // run of 2
      "2026-11-10",
      "2026-11-11",
      "2026-11-12",
      "2026-11-13", // run of 4 (the best)
      "2026-11-20", // run of 1
      "2026-12-08",
      "2026-12-07", // run of 2, written out of order
    ]);
    expect(bestStreak(h)).toBe(4);
  });

  it("ignores unticked entries (done:false) and counts across a month and a year end", () => {
    const h = habit("a", ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"], {
      days: {
        "2026-12-29": { done: false, at: 5 },
        "2026-12-30": { done: true, at: 1 },
        "2026-12-31": { done: true, at: 1 },
        "2027-01-01": { done: true, at: 1 },
        "2027-01-02": { done: true, at: 1 },
        "2027-01-03": { done: false, at: 5 },
      },
    });
    expect(bestStreak(h)).toBe(4);
  });

  it("does not break a run on a DST change day", () => {
    expect(bestStreak(habit("a", ["2026-03-28", "2026-03-29", "2026-03-30"]))).toBe(3);
    expect(bestStreak(habit("a", ["2026-10-24", "2026-10-25", "2026-10-26"]))).toBe(3);
    expect(bestStreak(habit("a", ["2026-11-01", "2026-11-02"]))).toBe(2);
  });
});

describe("historyGrid", () => {
  const flat = (g: ReturnType<typeof historyGrid>) => g.flat().map((c) => c.key);

  it("is 5 rows of 7, Monday first, ending with the current week", () => {
    const g = historyGrid(TODAY); // Tuesday 2026-12-08
    expect(g).toHaveLength(5);
    g.forEach((row) => expect(row).toHaveLength(7));
    expect(g[0][0].key).toBe("2026-11-09"); // a Monday, 4 weeks before this week's Monday
    expect(g[4][0].key).toBe("2026-12-07"); // this week's Monday
    expect(g[4][1].key).toBe(TODAY);
    expect(g[4][6].key).toBe("2026-12-13"); // Sunday
    for (const row of g) expect(parseDay(row[0].key).getDay()).toBe(1);
  });

  it("marks today and the days after it, and nothing before", () => {
    const g = historyGrid(TODAY);
    const cells = g.flat();
    expect(cells.filter((c) => c.isToday).map((c) => c.key)).toEqual([TODAY]);
    expect(cells.filter((c) => c.isFuture).map((c) => c.key)).toEqual([
      "2026-12-09",
      "2026-12-10",
      "2026-12-11",
      "2026-12-12",
      "2026-12-13",
    ]);
  });

  it("on a Monday the last row is mostly future; on a Sunday it is entirely past", () => {
    const mon = historyGrid("2026-12-07");
    expect(mon[4][0]).toMatchObject({ key: "2026-12-07", isToday: true, isFuture: false });
    expect(mon[4].slice(1).every((c) => c.isFuture)).toBe(true);
    const sun = historyGrid("2026-12-13");
    expect(sun[4][6]).toMatchObject({ key: "2026-12-13", isToday: true, isFuture: false });
    expect(sun[4].some((c) => c.isFuture)).toBe(false);
    expect(sun[4][0].key).toBe("2026-12-07");
  });

  it("walks across month and year ends without skipping or repeating a day", () => {
    const g = historyGrid("2027-01-05"); // Tuesday
    const keys = flat(g);
    expect(keys[0]).toBe("2026-12-07"); // Monday
    expect(keys).toContain("2026-12-31");
    expect(keys).toContain("2027-01-01");
    expect(new Set(keys).size).toBe(35);
    keys.slice(1).forEach((k, i) => expect(k).toBe(addDays(keys[i], 1)));
  });

  it("stays a straight run of 35 days through DST changes (EU and US)", () => {
    for (const t of ["2026-03-31", "2026-03-10", "2026-10-28", "2026-11-03"]) {
      const keys = flat(historyGrid(t));
      expect(new Set(keys).size).toBe(35);
      keys.slice(1).forEach((k, i) => expect(k).toBe(addDays(keys[i], 1)));
      expect(keys).toContain(t);
    }
    // EU spring-forward Sunday 2026-03-29 sits inside the grid for 2026-03-31.
    expect(flat(historyGrid("2026-03-31"))).toContain("2026-03-29");
  });

  it("honours a different number of weeks", () => {
    const g = historyGrid(TODAY, 2);
    expect(g).toHaveLength(2);
    expect(g[0][0].key).toBe("2026-11-30");
  });
});

function parseDay(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}
