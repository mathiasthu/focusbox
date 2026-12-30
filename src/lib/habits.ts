// Habit tracker: pure logic (no DOM, no clock). Callers pass `now` (ms) and `today`
// (a day key) in, so every function here is deterministic and testable.
//
// Habits sync across devices through the end-to-end-encrypted sync (blob key "habits",
// merged by mergeHabits in merge.ts); only the on/off switch is device-local (see
// habitsVisibility.ts). Each day carries the timestamp of its last change, and an untick
// writes `done:false` instead of deleting the entry, so the per-day last-writer-wins
// merge can tell "unticked" from "never ticked". A deleted habit stays in the list as a
// tombstone (`deleted: true`, no days) so the delete reaches the other devices; every
// list, count and stat here ignores tombstones.
import { newTaskId } from "./taskMap";

/** One day of one habit. `at` = ms timestamp of the last change to this day. */
export interface HabitDay {
  done: boolean;
  at: number;
}

export interface Habit {
  id: string;
  name: string;
  order: number;
  created_at: number;
  /** Last change of any kind (create, rename, delete or a tick). */
  updated_at: number;
  /**
   * Last change to the habit's own fields (create, rename, delete), NOT bumped by a tick.
   * The merge decides name/order/deleted on this stamp, so a tick made on one device
   * after an unsynced rename on another can't carry the old name back over the new one.
   */
  meta_at: number;
  /** Tombstone: the habit was deleted. Kept (with no days) so the delete syncs. */
  deleted?: boolean;
  /** Keyed by local calendar day, "YYYY-MM-DD". Keys are kept sorted when written. */
  days: Record<string, HabitDay>;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const WEEKDAY_INITIALS = ["S", "M", "T", "W", "T", "F", "S"]; // indexed by Date#getDay()

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** Local calendar day of `d` as "YYYY-MM-DD". Never toISOString: that is the UTC day,
 * which is yesterday before 07:00 at GMT+7. */
export function dayKey(d: Date): string {
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Local-midnight Date for a day key. Never `new Date("YYYY-MM-DD")`: that parses as UTC. */
export function parseDayKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** The day `n` calendar days from `key` (negative = earlier). Calendar arithmetic, not
 * 24h blocks, so a DST change can't skip or repeat a day. */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}

export function isDone(h: Habit, key: string): boolean {
  return h.days[key]?.done === true;
}

function sortDays(days: Record<string, HabitDay>): Record<string, HabitDay> {
  const out: Record<string, HabitDay> = {};
  for (const k of Object.keys(days).sort()) out[k] = { done: days[k].done, at: days[k].at };
  return out;
}

/**
 * The one canonical shape of a habit: fixed key order, `deleted` present only when true,
 * no days on a tombstone, day keys sorted. Everything that feeds the sync comparison
 * (normalizeHabits, mergeHabits) builds habits through this, so two equal habits always
 * serialize to the same JSON and a no-change sync cycle doesn't re-push.
 */
export function canonicalHabit(h: Habit): Habit {
  const base = {
    id: h.id,
    name: h.name,
    order: h.order,
    created_at: h.created_at,
    updated_at: h.updated_at,
    meta_at: h.meta_at,
  };
  return h.deleted === true ? { ...base, deleted: true, days: {} } : { ...base, days: sortDays(h.days ?? {}) };
}

/** The habits the user can see: everything except tombstones. */
export function liveHabits(habits: Habit[]): Habit[] {
  return habits.filter((h) => !h.deleted);
}

/** Flip a day's done state. An untick keeps the entry with done:false (never deletes). */
export function toggleDay(h: Habit, key: string, now: number): Habit {
  // A deliberate toggle must be newer than the tick it replaces, even if this
  // device's clock trails the one that wrote that tick.
  const at = Math.max(now, (h.days[key]?.at ?? -1) + 1);
  return {
    ...h,
    days: sortDays({ ...h.days, [key]: { done: !isDone(h, key), at } }),
    updated_at: Math.max(h.updated_at, at),
  };
}

/** A sync can replace the list between paint and click. Apply the requested
 * change to the latest list only if this day's check still matches the screen. */
export function toggleDisplayedDay(
  habits: Habit[], shown: Habit, key: string, now: number, shownKey = key,
): Habit[] {
  if (shown.deleted || key > dayKey(new Date(now))) return habits;
  const current = habits.find((h) => h.id === shown.id);
  if (!current || current.deleted || isDone(current, key) !== isDone(shown, shownKey)) return habits;
  return habits.map((h) => h === current ? toggleDay(h, key, now) : h);
}

export function newHabit(name: string, order: number, now: number): Habit {
  const id =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : newTaskId();
  return {
    id,
    name: name.trim(),
    order,
    created_at: now,
    updated_at: now,
    meta_at: now,
    days: {},
  };
}

/** Returns `h` itself when the name is empty or unchanged, so callers can skip a write. */
export function renameHabit(h: Habit, name: string, now: number): Habit {
  const next = name.trim();
  if (!next || next === h.name) return h;
  return { ...h, name: next, updated_at: now, meta_at: now };
}

/** Delete as a tombstone: kept in the list so the delete syncs, with its days dropped. */
export function deleteHabit(h: Habit, now: number): Habit {
  return canonicalHabit({ ...h, deleted: true, updated_at: now, meta_at: now, days: {} });
}

/** Consecutive done days ending today if today is done, else ending yesterday (the day
 * isn't over yet, so an unticked today doesn't break the streak). 0 if neither is done. */
export function streak(h: Habit, today: string): number {
  let key = isDone(h, today) ? today : addDays(today, -1);
  let n = 0;
  while (isDone(h, key)) {
    n++;
    key = addDays(key, -1);
  }
  return n;
}

/** The last 7 days, oldest first, ending today, each with its weekday initial. */
export function lastSevenDays(today: string): { key: string; initial: string }[] {
  const out: { key: string; initial: string }[] = [];
  for (let i = 6; i >= 0; i--) {
    const key = addDays(today, -i);
    out.push({ key, initial: WEEKDAY_INITIALS[parseDayKey(key).getDay()] });
  }
  return out;
}

/** The longest run of consecutive done days ever recorded (0 if none). Consecutive means
 * the next calendar day (addDays), so gaps, month ends and DST changes are handled. */
export function bestStreak(h: Habit): number {
  const keys = Object.keys(h.days)
    .filter((k) => h.days[k].done)
    .sort();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const k of keys) {
    run = prev !== null && addDays(prev, 1) === k ? run + 1 : 1;
    if (run > best) best = run;
    prev = k;
  }
  return best;
}

/** One square of the history calendar. */
export interface HistoryCell {
  key: string;
  isToday: boolean;
  /** After today: not yet ticked-able, drawn as an empty dashed square. */
  isFuture: boolean;
}

/**
 * The history calendar: `weeks` rows of 7 days, Monday first, the last row being the
 * calendar week that contains `today` (so the days after today in that week are future
 * cells). Built from addDays only, so month ends and DST changes can't skip or repeat a day.
 */
export function historyGrid(today: string, weeks = 5): HistoryCell[][] {
  const mondayIndex = (parseDayKey(today).getDay() + 6) % 7; // Mon=0 … Sun=6
  const firstMonday = addDays(today, -mondayIndex - 7 * (weeks - 1));
  const rows: HistoryCell[][] = [];
  for (let w = 0; w < weeks; w++) {
    const row: HistoryCell[] = [];
    for (let d = 0; d < 7; d++) {
      const key = addDays(firstMonday, w * 7 + d);
      row.push({ key, isToday: key === today, isFuture: key > today });
    }
    rows.push(row);
  }
  return rows;
}

export function todayProgress(habits: Habit[], today: string): { done: number; total: number } {
  const live = liveHabits(habits);
  return { done: live.filter((h) => isDone(h, today)).length, total: live.length };
}

/** Ticks in the last 7 days over the days each habit could have been ticked (days on or
 * after the one it was created, at most 7), as a 0..1 fraction. null when no habit has
 * an eligible day. Ticks before a habit's creation day are not counted, so it can't pass 1. */
export function weekRate(habits: Habit[], today: string): number | null {
  const keys = lastSevenDays(today).map((d) => d.key);
  let done = 0;
  let eligible = 0;
  for (const h of liveHabits(habits)) {
    const first = dayKey(new Date(h.created_at));
    for (const k of keys) {
      if (k < first) continue; // "YYYY-MM-DD" strings sort chronologically
      eligible++;
      if (isDone(h, k)) done++;
    }
  }
  return eligible === 0 ? null : done / eligible;
}

/** "TUE 8 DEC" for the column header. */
export function dayLabel(key: string): string {
  return parseDayKey(key)
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
    .replace(/,/g, "")
    .toUpperCase();
}

function byOrderThenId(a: Habit, b: Habit): number {
  return a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** A sorted copy: by order, then id (stable across devices). */
export function sortHabits(habits: Habit[]): Habit[] {
  return habits.slice().sort(byOrderThenId);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function validDayKey(k: string): boolean {
  return DAY_RE.test(k) && dayKey(parseDayKey(k)) === k; // rejects 2026-02-31 and the like
}

/** Defensive parse of persisted or synced data (a hand-edited file, an older or newer
 * build, a half-written value, a remote blob). Drops malformed entries, coerces what it
 * can, never throws. Keeps tombstones. `stamp` is applied to every finite timestamp
 * (the sync path passes the skew clamp; local loads leave them as they are). */
export function normalizeHabits(
  raw: unknown,
  now: number,
  stamp: (t: number) => number = (t) => t,
): Habit[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, Habit>();
  raw.forEach((item, index) => {
    if (!isObj(item)) return;
    const { id, name } = item;
    if (typeof id !== "string" || !id) return;
    if (typeof name !== "string" || !name.trim()) return;
    const created_at = isNum(item.created_at) ? stamp(item.created_at) : now;
    const updated_at = isNum(item.updated_at) ? stamp(item.updated_at) : created_at;
    const deleted = item.deleted === true;
    const days: Record<string, HabitDay> = {};
    if (!deleted && isObj(item.days)) {
      for (const [k, v] of Object.entries(item.days)) {
        if (!validDayKey(k) || !isObj(v)) continue;
        days[k] = { done: v.done === true, at: isNum(v.at) ? stamp(v.at) : 0 };
      }
    }
    const habit = canonicalHabit({
      id,
      name: name.trim(),
      order: isNum(item.order) ? item.order : index,
      created_at,
      updated_at,
      // Data from before this field existed: no known metadata change after creation.
      meta_at: isNum(item.meta_at) ? stamp(item.meta_at) : created_at,
      deleted,
      days,
    });
    const seen = byId.get(id);
    if (!seen || habit.updated_at > seen.updated_at) byId.set(id, habit); // duplicate id: newest wins
  });
  return sortHabits([...byId.values()]);
}
