// The user's own list in the notes next to Today's 3: pure logic.
//
// Two jobs. (1) Is there a list of today's in the notes? Then it wins and the card steps
// aside. Notes carry no dates, so a memory per day keeps the lines that were there when the
// day began; only lines added since count. (2) A line that gets crossed off may be a Todoist
// task under a slightly different spelling: find it, so the app can ask about it.
import { noteChecklistItems } from "./mobileNotes";
import { findTodayBlock, norm } from "./notesThree";
import type { NotesDoc } from "./store";

export interface PlanLine {
  text: string;
  key: string;
  done: boolean;
  /** In the list the app itself wrote when Today's 3 was confirmed. */
  fromApp: boolean;
  /** Where it stands in the notes, for as long as they don't change. */
  path: number[];
}

export interface PlanMemory {
  day: string;
  /** Lines that were already there when the day began. */
  old: string[];
  /** Lines crossed off today that the user hasn't been asked about yet (or hasn't answered). */
  crossed: string[];
}

/** One line isn't a list: a single bullet can be any note. */
const MIN_LINES = 2;

/** Every top-level list line; steps under a line are left out. */
export function planLines(doc: NotesDoc, heading: string): PlanLine[] {
  const appList = findTodayBlock(doc, heading)?.listIndexes[0] ?? -1;
  return noteChecklistItems(doc)
    .filter((i) => i.depth === 0)
    .map((i) => ({ text: i.text, key: norm(i.text), done: i.done, fromApp: i.path[0] === appList, path: i.path }));
}

export function startDay(day: string, lines: PlanLine[]): PlanMemory {
  return { day, old: [...new Set(lines.map((l) => l.key))], crossed: [] };
}

function isStrings(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** A stored memory, or null when it is from another day or has a bad shape. */
export function readMemory(raw: unknown, day: string): PlanMemory | null {
  const m = raw as PlanMemory | null;
  if (!m || typeof m !== "object" || m.day !== day || !isStrings(m.old) || !isStrings(m.crossed)) return null;
  return { day, old: m.old, crossed: m.crossed };
}

/**
 * The lines still to do in today's own list, in order; empty when there is no such list. In the
 * classic look the list under today's date is the one the app wrote itself, so it doesn't count.
 * The new look writes no list, so there (`dated`) it is the user's, whenever it was written.
 */
export function ownOpenLines(lines: PlanLine[], memory: PlanMemory | null, dated = false): PlanLine[] {
  if (!memory) return [];
  const old = new Set(memory.old);
  const own = lines.filter((l) => (l.fromApp ? dated : !old.has(l.key)));
  return own.length >= MIN_LINES ? own.filter((l) => !l.done) : [];
}

/** Lines still to do in today's own list; 0 when there is no such list. */
export function ownLinesLeft(lines: PlanLine[], memory: PlanMemory | null): number {
  return ownOpenLines(lines, memory).length;
}

/** Bring `crossed` in line with an edit. Only a line seen open and then done counts as crossed off. */
export function trackCrossed(memory: PlanMemory, prev: PlanLine[], next: PlanLine[]): PlanMemory {
  const wasOpen = new Set(prev.filter((l) => !l.done).map((l) => l.key));
  const done = new Set(next.filter((l) => l.done).map((l) => l.key));
  const kept = memory.crossed.filter((k) => done.has(k));
  const added = [...done].filter((k) => wasOpen.has(k) && !kept.includes(k));
  if (!added.length && kept.length === memory.crossed.length) return memory;
  return { ...memory, crossed: [...kept, ...added] };
}

export function forgetCrossed(memory: PlanMemory, key: string): PlanMemory {
  return { ...memory, crossed: memory.crossed.filter((k) => k !== key) };
}

// ---------------------------------------------------------------------------------------
// Matching a line to a task
// ---------------------------------------------------------------------------------------

function words(s: string): string[] {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Edits between two words; swapping two neighbouring letters is one edit. */
function edits(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Typos only in longer words: "Sam" and "Pam" are two people, and 12 is not 13. Null = different words. */
function wordCost(a: string, b: string): number | null {
  if (a === b) return 0;
  const len = Math.max(a.length, b.length);
  if (Math.min(a.length, b.length) < 5 || /\d/.test(a + b)) return null;
  const n = edits(a, b);
  return n <= (len >= 8 ? 2 : 1) ? n : null;
}

/** How far a line is from a title, or null when it isn't the same thing. */
function lineCost(line: string[], title: string[]): number | null {
  if (!title.length || line.length < title.length) return null;
  // The line may say up to two words more ("Pay wedding deposit by bank"), not for one-word titles.
  const extra = line.length - title.length;
  if (extra > (title.length >= 2 ? 2 : 0)) return null;
  let cost = extra;
  let i = 0;
  for (const word of title) {
    let c: number | null = null;
    while (i < line.length && c === null) c = wordCost(line[i++], word);
    if (c === null) return null;
    cost += c;
  }
  return cost;
}

/** The one task a line stands for; null when none fits, or two fit equally well. */
export function matchTask<T>(text: string, tasks: T[], titles: (t: T) => string[]): T | null {
  const line = words(text);
  let best: T | null = null;
  let bestCost = Infinity;
  let tie = false;
  for (const t of tasks) {
    const costs = titles(t).map((x) => lineCost(line, words(x))).filter((c): c is number => c !== null);
    if (!costs.length) continue;
    const cost = Math.min(...costs);
    if (cost < bestCost) [best, bestCost, tie] = [t, cost, false];
    else if (cost === bestCost) tie = true;
  }
  return tie ? null : best;
}
