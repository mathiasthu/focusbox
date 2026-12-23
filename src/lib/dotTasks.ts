// The new look shows one task at a time. This decides which ones there are and in what order:
// 1. the line in the notes that is the focus task, 2. lines of the notes picked with "Do this" that
// aren't done yet, 3. Todoist (Today's 3 first), 4. Focusbox's own list when the Today view is off.
// The rest of the notes stays notes. Pure logic.
import { matchTask } from "./notesPlan";
import { norm } from "./notesThree";
import type { RankedTask, TodayTask } from "./todayRank";

export interface DotTask {
  /** "l:" a line in the notes, "t:" Todoist, "o:" Focusbox's own list, "x:" typed for now. */
  key: string;
  source: "line" | "todoist" | "own" | "typed";
  id: string;
  title: string;
  /** One short line under the first move; "" = nothing to say. */
  why: string;
  minutes: number | null;
  firstStep: string;
  /** Open subtasks in Todoist: when there are any, they are the moves. */
  steps: string[];
  /** The Todoist task (also for a line that stands for one). */
  ranked: RankedTask | null;
  /** Where a line stands in the notes right now. */
  path?: number[];
}

type Line = { text: string; path: number[] };

interface Sources {
  /** The focus line, while it isn't done. */
  focus: Line | null;
  /** Lines the user picked before, still open. */
  kept: Line[];
  ranked: RankedTask[];
  /** Ids of Today's 3, in order. */
  three: string[];
  /** Every open Todoist task, to find subtasks. */
  all: TodayTask[];
  own: { id: string; text: string; done: boolean }[];
  typed: string[];
  /** Todoist tasks that stay out of sight: their line in the notes was finished today. */
  asleep: string[];
  why: (t: RankedTask) => string;
  firstStep: (t: RankedTask) => string | undefined;
}

export function buildDotTasks(s: Sources): DotTask[] {
  const out: DotTask[] = [];
  const used = new Set<string>(s.asleep);
  const subtasks = (id: string) => s.all.filter((t) => t.parentId === id).map((t) => t.content.trim()).filter(Boolean);
  const from = (r: RankedTask | null) => ({
    why: r ? s.why(r) : "",
    minutes: r?.task.minutes ?? null,
    firstStep: (r && s.firstStep(r)) || "",
    steps: r ? subtasks(r.task.id) : [],
    ranked: r,
  });
  const line = ({ text, path }: Line) => {
    const key = `l:${norm(text)}`;
    if (!norm(text) || out.some((t) => t.key === key)) return;
    const r = matchTask(text, s.ranked, (t) => [t.title, t.task.content]);
    if (r) used.add(r.task.id);
    out.push({ key, source: "line", id: norm(text), title: text, path, ...from(r) });
  };
  if (s.focus) line(s.focus);
  for (const text of s.typed) {
    out.push({ key: `x:${norm(text)}`, source: "typed", id: norm(text), title: text, ...from(null) });
  }
  for (const l of s.kept) line(l);
  const byId = new Map(s.ranked.map((r) => [r.task.id, r]));
  const first = s.three.map((id) => byId.get(id)).filter((r): r is RankedTask => !!r);
  for (const r of [...first, ...s.ranked]) {
    if (used.has(r.task.id)) continue;
    used.add(r.task.id);
    out.push({ key: `t:${r.task.id}`, source: "todoist", id: r.task.id, title: r.title, ...from(r) });
  }
  for (const t of s.own) {
    if (!t.done && t.text.trim()) out.push({ key: `o:${t.id}`, source: "own", id: t.id, title: t.text.trim(), ...from(null) });
  }
  return out;
}

/** The tasks in the order the user left them in today. New ones slot in after their neighbour, but
 *  never push away the one on top. */
export function arrange<T extends { key: string }>(tasks: T[], order: string[]): T[] {
  const has = new Map(tasks.map((t) => [t.key, t]));
  const keys = order.filter((k, i) => has.has(k) && order.indexOf(k) === i);
  if (!keys.length) return tasks;
  tasks.forEach((t, i) => {
    if (keys.includes(t.key)) return;
    const at = i > 0 ? keys.indexOf(tasks[i - 1].key) : -1;
    keys.splice(Math.max(1, at + 1), 0, t.key);
  });
  return keys.map((k) => has.get(k)!);
}

/** "Something else": the first one steps back two places, so it stays in sight. */
export function stepBack(keys: string[]): string[] {
  if (keys.length < 2) return keys;
  const [first, ...rest] = keys;
  rest.splice(Math.min(2, rest.length), 0, first);
  return rest;
}

/** "Do this now". */
export function toFront(keys: string[], key: string): string[] {
  return [key, ...keys.filter((k) => k !== key)];
}

export const SHORTEST = 5;
/** The biggest the dot gets, also by pulling it. */
export const LONGEST = 60;
/** The longest block: four hours. */
export const MOST = 240;

/** The length the dot starts with: the task's own estimate in steps of five, else ten minutes. */
export function planMinutes(minutes: number | null): number {
  if (!minutes || minutes <= 0) return 10;
  return Math.min(MOST, Math.max(SHORTEST, Math.round(minutes / 5) * 5));
}
