// Today's 3: the daily pick of three Todoist tasks.
//
// Pure logic, no clock and no I/O: callers pass the day key in and store the Pick
// themselves. Every function returns a new object and mutates nothing.

import { eligible, projectNames, signals, tier, type RankedTask, type TodayTask } from "./todayRank";

export const THREE = 3;

export interface Pick {
  day: string;
  ids: string[];
  /** Ids the user chose by hand; they keep their row when the ranking changes. */
  pinned: string[];
  confirmed: boolean;
}

export type ThreeState = "proposal" | "active" | "finished" | "empty";

export interface ThreeView {
  state: ThreeState;
  /** Proposal rows, or current + "then" rows, in pick order. */
  three: RankedTask[];
  /** Proposal: row 1; active: first of three; else null. */
  current: RankedTask | null;
  /** Every other visible task, ranked order, skipped last. */
  rest: RankedTask[];
  /** 1-based place of `current` among `three` (always 1 when active). */
  position: number;
  total: number;
}

export function emptyPick(day: string): Pick {
  return { day, ids: [], pinned: [], confirmed: false };
}

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** A stored pick, or an empty one when it is from another day or has a bad shape. */
export function fromStored(raw: unknown, day: string): Pick {
  if (!raw || typeof raw !== "object") return emptyPick(day);
  const p = raw as Record<string, unknown>;
  if (p.day !== day || !isStrings(p.ids) || !isStrings(p.pinned) || typeof p.confirmed !== "boolean") {
    return emptyPick(day);
  }
  return { day, ids: [...p.ids], pinned: [...p.pinned], confirmed: p.confirmed };
}

/** Bring the pick in line with a new ranking. Confirmed picks only lose ids; never gain. */
export function reconcile(pick: Pick, rankedIds: string[], skipped: string[]): Pick {
  const inRanking = new Set(rankedIds);
  if (pick.confirmed) {
    return { ...pick, ids: pick.ids.filter((id) => inRanking.has(id)), pinned: pick.pinned.filter((id) => inRanking.has(id)) };
  }
  const pinned = pick.pinned.filter((id) => inRanking.has(id));
  const rows: (string | null)[] = Array.from({ length: THREE }, (_, i) => {
    const id = pick.ids[i];
    return id !== undefined && pinned.includes(id) ? id : null;
  });
  const taken = new Set(rows.filter((id): id is string => id !== null));
  const skippedSet = new Set(skipped);
  const free = rankedIds.filter((id) => !taken.has(id));
  const candidates = [...free.filter((id) => !skippedSet.has(id)), ...free.filter((id) => skippedSet.has(id))];
  let next = 0;
  for (let i = 0; i < THREE; i++) {
    if (rows[i] === null && next < candidates.length) rows[i] = candidates[next++];
  }
  const ids = rows.filter((id): id is string => id !== null);
  return { ...pick, ids, pinned: pinned.filter((id) => ids.includes(id)) };
}

/** Proposal only: put `id` at row `index` and pin it. An id already in another row exchanges rows. */
export function swapRow(pick: Pick, index: number, id: string): Pick {
  const ids = [...pick.ids];
  const from = ids.indexOf(id);
  if (from >= 0 && index < ids.length) {
    [ids[index], ids[from]] = [ids[from], ids[index]];
  } else {
    if (from >= 0) ids.splice(from, 1);
    if (index < ids.length) ids[index] = id;
    else ids.push(id);
  }
  const pinned = [...pick.pinned.filter((p) => ids.includes(p) && p !== id), id];
  return { ...pick, ids, pinned };
}

export function confirmPick(pick: Pick): Pick {
  return { ...pick, ids: [...pick.ids], pinned: [...pick.pinned], confirmed: true };
}

/** Confirmed only: `id` becomes the current task (position 0). */
export function makeCurrent(pick: Pick, id: string): Pick {
  if (!pick.confirmed) return pick;
  const ids = [...pick.ids];
  const from = ids.indexOf(id);
  if (from >= 0) {
    [ids[0], ids[from]] = [ids[from], ids[0]];
  } else {
    ids.unshift(id);
    if (ids.length > THREE) ids.pop();
  }
  return { ...pick, ids };
}

/** A task left the pick for good (Done committed, Not today). No refill. */
export function dropOut(pick: Pick, id: string): Pick {
  return { ...pick, ids: pick.ids.filter((x) => x !== id), pinned: pick.pinned.filter((x) => x !== id) };
}

export function pickMore(day: string): Pick {
  return emptyPick(day);
}

/**
 * What the card shows. Ids in `hide` (pending Done) are left out but stay in the pick.
 * `ranked` is null while the first ranking is still loading ("empty"); an empty list with a
 * confirmed pick means the day's work is done ("finished").
 */
export function view(pick: Pick, ranked: RankedTask[] | null, hide: string[]): ThreeView {
  const list = ranked ?? [];
  const hidden = new Set(hide);
  const byId = new Map(list.map((x) => [x.task.id, x]));
  const three = pick.ids
    .filter((id) => !hidden.has(id))
    .map((id) => byId.get(id))
    .filter((x): x is RankedTask => !!x);
  const picked = new Set(pick.ids);
  const rest = list.filter((x) => !picked.has(x.task.id) && !hidden.has(x.task.id));
  const state: ThreeState =
    ranked === null || (list.length === 0 && !pick.confirmed)
      ? "empty"
      : !pick.confirmed
        ? "proposal"
        : three.length > 0
          ? "active"
          : "finished";
  const current = state === "empty" || state === "finished" ? null : three[0] ?? null;
  return { state, three, current, rest, position: current ? 1 : 0, total: three.length };
}

/** How many of `rest` sit on the top tier (deadline or money at risk). */
export function urgentCount(rest: RankedTask[], tasks: TodayTask[], today: string): number {
  const notNames = projectNames(eligible(tasks));
  return rest.filter((x) => tier(signals(x.task, today, notNames)) === 0).length;
}

/** Remember first steps per task id: a later ranking without a step keeps the old one. */
export function mergeSteps(prev: Record<string, string>, ranked: RankedTask[]): Record<string, string> {
  const out = { ...prev };
  for (const x of ranked) {
    if (x.firstStep) out[x.task.id] = x.firstStep;
  }
  return out;
}
